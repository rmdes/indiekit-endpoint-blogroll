import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dashboardController } from "../lib/controllers/dashboard.js";
import { getList } from "../lib/list.js";
import { getBlogs, removeCopies, upsertBlog } from "../lib/storage/blogs.js";
import { parseOpml } from "../lib/sync/opml.js";
import { syncMicrosubSource } from "../lib/sync/microsub.js";
import { runFullSync } from "../lib/sync/scheduler.js";
import { createApplication } from "./support/database.js";

const docs = (application, name) => application.getBlogrollDb().collection(name).docs;
const blog = (id, extra = {}) => ({
  _id: id,
  title: id,
  feedUrl: `https://${id}.example/feed`,
  status: "active",
  hidden: false,
  category: "c",
  sourceId: "s",
  createdAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});

describe("list", () => {
  const application = createApplication({
    blogrollBlogs: [
      ...Array.from({ length: 313 }, (_, index) => blog(`blog${String(index).padStart(3, "0")}`)),
      ...Array.from({ length: 12 }, (_, index) => blog(`zz${index}`, { status: "error" })),
      blog("pinned", { pinned: true, category: "" }),
      blog("secret", { hidden: true }),
      blog("gone", { status: "deleted" }),
    ],
  });

  it("reaches every blog, 20 a page, pinned ones first", async () => {
    const seen = new Set();
    for (let page = 1; page <= 17; page++) {
      const { blogs } = await getList(application, { page: String(page) });
      if (page === 1) assert.equal(blogs[0].title, "pinned");
      for (const { title } of blogs) seen.add(title);
    }
    assert.equal(seen.size, 327);
    assert.ok(!seen.has("gone"));
  });

  it("counts and shows all errors, not only those of the first 100", async () => {
    const { blogs, filters } = await getList(application, { status: "error" });
    assert.equal(blogs.length, 12);
    assert.equal(filters.find(({ name }) => name === "error").count, 12);
  });

  it("searches, filters by category, and copes with odd queries", async () => {
    assert.deepEqual((await getList(application, { q: "ZZ11" })).blogs.map(({ title }) => title), ["zz11"]);
    assert.deepEqual((await getList(application, { category: "Uncategorized" })).blogs.map(({ title }) => title), ["pinned"]);
    const odd = await getList(application, { status: "constructor", q: ["a"], page: "999" });
    assert.deepEqual([odd.status, odd.q, odd.blogs.length], ["all", "", 7]);
  });
});

describe("a blog in several sources", () => {
  const data = { title: "A", feedUrl: "https://a.example/feed", siteUrl: "", feedType: "rss", category: "c" };

  it("is listed once", async () => {
    const application = createApplication();
    await upsertBlog(application, { ...data, sourceId: "one" });
    await upsertBlog(application, { ...data, sourceId: "two", title: "Other" });
    await upsertBlog(application, { ...data, sourceId: "one", title: "New" });
    const blogs = await getBlogs(application);
    assert.deepEqual(blogs.map(({ title, sourceId }) => [title, sourceId]), [["New", "one"]]);
  });

  it("does not replace one added by hand", async () => {
    const application = createApplication({ blogrollBlogs: [blog("a", { sourceId: null })] });
    await upsertBlog(application, { ...data, sourceId: "one" });
    assert.deepEqual((await getBlogs(application)).map(({ title }) => title), ["a"]);
  });

  it("loses its old copies and their posts, but not what was changed by hand", async () => {
    const same = { feedUrl: "https://a.example/feed" };
    const application = createApplication({
      blogrollBlogs: [
        blog("old", same),
        blog("edited", { ...same, manualFields: ["category"], createdAt: "2026-03-01T00:00:00.000Z" }),
        blog("deleted", { ...same, status: "deleted" }),
        blog("alone"),
        blog("no-feed-1", { feedUrl: undefined }),
        blog("no-feed-2", { feedUrl: undefined }),
      ],
      blogrollItems: [{ _id: "1", blogId: "old" }, { _id: "2", blogId: "edited" }],
    });
    assert.equal(await removeCopies(application), 1);
    assert.deepEqual(docs(application, "blogrollBlogs").map(({ _id }) => _id), ["edited", "deleted", "alone", "no-feed-1", "no-feed-2"]);
    assert.deepEqual(docs(application, "blogrollItems").map(({ _id }) => _id), ["2"]);
    assert.equal(await removeCopies(application), 0);
  });
});

describe("Microsub", () => {
  const source = { _id: "s", type: "microsub", name: "M" };
  const follow = (application, feeds) => {
    application.getBlogrollDb().collection("microsub_feeds").docs = feeds;
    return syncMicrosubSource(application, source);
  };
  const feed = (id, extra) => ({ _id: id, channelId: "c", url: `https://${id}.example/feed`, title: id, ...extra });

  it("passes on why a feed fails, and that it works again", async () => {
    const application = createApplication({ microsub_channels: [{ _id: "c", name: "News" }], microsub_feeds: [], blogrollSources: [source] });
    await follow(application, [feed("a", { status: "error", lastError: "HTTP 410" })]);
    let [{ status, lastError }] = await getBlogs(application);
    assert.deepEqual([status, lastError], ["error", "HTTP 410"]);
    await follow(application, [feed("a", { status: "active" })]);
    [{ status, lastError }] = await getBlogs(application);
    assert.deepEqual([status, lastError], ["active", null]);
  });

  it("brings back a blog that is followed again", async () => {
    const application = createApplication({ microsub_channels: [{ _id: "c", name: "News" }], microsub_feeds: [], blogrollSources: [source] });
    await follow(application, [feed("a"), feed("b")]);
    await follow(application, [feed("b")]);
    assert.deepEqual((await getBlogs(application)).map(({ title }) => title), ["b"]);
    await follow(application, [feed("a"), feed("b")]);
    assert.deepEqual((await getBlogs(application)).map(({ title }) => title), ["a", "b"]);
  });
});

it("reads folders in folders, with the innermost as category", async () => {
  const outline = (name) => `<outline text="${name}" xmlUrl="https://${name}.example/feed"/>`;
  const blogs = await parseOpml(
    `<opml version="2.0"><body>${outline("a")}<outline text="Out">${outline("b")}<outline text="In">${outline("c")}</outline></outline></body></opml>`,
  );
  assert.deepEqual(blogs.map(({ title, category }) => [title, category]), [["a", ""], ["b", "Out"], ["c", "In"]]);
  assert.deepEqual(await parseOpml("<opml><body/></opml>"), []);
});

describe("Sync Now", () => {
  const sync = async (application) => {
    const request = {
      app: { locals: { application } },
      baseUrl: "/blogrollapi",
      session: {},
      __: (key, values) => `${key} ${JSON.stringify(values ?? {})}`,
    };
    await dashboardController.sync(request, { redirect() {} });
    return request.session.messages[0];
  };

  it("reads five feeds at a time, and says how many failed", async (t) => {
    let [now, most] = [0, 0];
    t.mock.method(globalThis, "fetch", async (url) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      now--;
      return url.includes("blog3") ? new Response("", { status: 404 }) : Response.json({ items: [] });
    });
    const application = createApplication({ blogrollBlogs: Array.from({ length: 12 }, (_, index) => blog(`blog${index}`)) });
    const { type, content } = await sync(application);
    assert.equal(most, 5);
    assert.equal(type, "success");
    assert.match(content, /"blogs":11/);
    assert.match(content, /blogs_failed {"count":1}/);
  });

  it("answers after 20 seconds, while the sync goes on", async (t) => {
    let finish;
    t.mock.method(globalThis, "fetch", () => new Promise((resolve) => (finish = resolve)));
    const application = createApplication({ blogrollBlogs: [blog("a")] });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const answer = sync(application);
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(20_000);
    assert.match((await answer).content, /ongoing/);
    assert.deepEqual(await runFullSync(application), { skipped: true });
    finish(Response.json({ items: [] }));
    while (docs(application, "blogrollMeta").length === 0) await new Promise((resolve) => setImmediate(resolve));
  });
});
