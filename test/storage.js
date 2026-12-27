import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ObjectId } from "mongodb";

import { apiController } from "../lib/controllers/api.js";
import { openFormatsController } from "../lib/controllers/open-formats.js";
import {
  createBlog,
  deleteBlog,
  getBlog,
  getBlogs,
  updateBlog,
  upsertBlog,
} from "../lib/storage/blogs.js";
import { deleteOldItems, getItems, saveItems } from "../lib/storage/items.js";
import { createSource, deleteSource, getSource } from "../lib/storage/sources.js";
import { syncMicrosubSource } from "../lib/sync/microsub.js";
import { clearAndResync, runFullSync } from "../lib/sync/scheduler.js";
import { syncBlogItems } from "../lib/sync/feed.js";
import { call, createApplication } from "./support/database.js";

const day = 86_400_000;
const ago = (days) => new Date(Date.now() - days * day).toISOString();
const item = (uid, extra = {}) => ({
  uid,
  url: `https://a.example/${uid}`,
  title: uid,
  summary: `About ${uid}`,
  content: { html: null, text: null },
  published: ago(1),
  ...extra,
});
const docs = (application, name) => application.getBlogrollDb().collection(name).docs;

describe("identifiers", () => {
  it("gives new documents one of their own, usable in an address", async () => {
    const application = createApplication();
    const source = await createSource(application, { type: "opml_file", name: "S" });
    assert.equal(typeof source._id, "string");
    assert.equal((await getSource(application, source._id)).name, "S");

    await upsertBlog(application, { title: "A", feedUrl: "https://a.example/feed", siteUrl: "", feedType: "rss", category: "c", sourceId: source._id });
    const [blog] = await getBlogs(application);
    await saveItems(application, blog._id, [item("one")]);

    const { body } = await call(apiController.getBlog, application, { params: { id: blog._id } });
    assert.equal(body.id, blog._id);
    assert.equal(body.items[0].title, "one");

    await deleteSource(application, source._id);
    for (const name of ["blogrollSources", "blogrollBlogs", "blogrollItems"]) {
      assert.equal(docs(application, name).length, 0, name);
    }
  });

  it("still finds documents MongoDB identified", async () => {
    const sourceId = new ObjectId();
    const _id = new ObjectId();
    const application = createApplication({
      blogrollBlogs: [{ _id, sourceId, title: "Old", feedUrl: "https://a.example/feed", category: "c", status: "active", hidden: false }],
      blogrollItems: [{ _id: new ObjectId(), blogId: _id, ...item("one") }],
    });

    // A resync updates the blog and its item, rather than adding them again
    await upsertBlog(application, { title: "New", feedUrl: "https://a.example/feed", siteUrl: "", feedType: "rss", category: "c", sourceId });
    assert.equal(docs(application, "blogrollBlogs").length, 1);
    assert.equal(await saveItems(application, _id, [item("one"), item("two")]), 1);

    const { body } = await call(apiController.listItems, application, { query: { blog: String(_id) } });
    assert.equal(body.items.length, 2);
    assert.equal(body.items[0].blog.id, String(_id));
    assert.equal(body.items[0].blog.title, "New");

    assert.equal((await updateBlog(application, String(_id), { title: "Mine" })).title, "Mine");
    assert.equal(await deleteBlog(application, String(_id)), true);
    assert.equal(docs(application, "blogrollItems").length, 0);
    assert.equal((await getBlog(application, String(_id))).status, "deleted");
  });

  it("answers an unknown one with 404", async () => {
    const application = createApplication();
    for (const id of ["nope", String(new ObjectId())]) {
      const { statusCode } = await call(apiController.getBlog, application, { params: { id } });
      assert.equal(statusCode, 404, id);
    }
  });
});

describe("resync", () => {
  it("keeps manual edits and does not bring back a deleted blog", async () => {
    const application = createApplication();
    const data = { title: "A", feedUrl: "https://a.example/feed", siteUrl: "", feedType: "rss", category: "c", sourceId: "s" };
    assert.equal((await upsertBlog(application, data)).upserted, true);
    const [{ _id }] = await getBlogs(application);

    await updateBlog(application, _id, { category: "mine", manualFields: ["category"] });
    assert.equal((await upsertBlog(application, { ...data, title: "B" })).upserted, false);
    const blog = await getBlog(application, _id);
    assert.deepEqual([blog.title, blog.category], ["B", "mine"]);

    await deleteBlog(application, _id);
    assert.equal((await upsertBlog(application, data)).skippedDeleted, true);
    assert.equal((await getBlogs(application)).length, 0);
  });

  it("removes only the Microsub blogs no longer followed", async () => {
    const [channel, kept] = [new ObjectId(), new ObjectId()];
    const source = { _id: "s", type: "microsub", name: "M" };
    const application = createApplication({
      microsub_channels: [{ _id: channel, name: "News" }],
      microsub_feeds: [{ _id: kept, channelId: channel, url: "https://kept.example/feed", title: "Kept" }],
      blogrollSources: [source],
      blogrollBlogs: [{ _id: "x", source: "microsub", sourceId: "s", microsubFeedId: "gone", title: "Gone", feedUrl: "https://gone.example/feed", status: "active" }],
    });
    const result = await syncMicrosubSource(application, source);
    assert.deepEqual([result.success, result.added, result.orphaned], [true, 1, 1]);
    assert.deepEqual((await getBlogs(application)).map(({ title }) => title), ["Kept"]);
  });
});

describe("items", () => {
  const blogs = [
    { _id: "a", title: "A", category: "c", status: "active", hidden: false },
    { _id: "b", title: "B", category: "", status: "active", hidden: false },
  ];

  it("pages and filters newest first", async () => {
    const application = createApplication({ blogrollBlogs: blogs });
    await saveItems(application, "a", [1, 3, 5].map((n) => item(`a${n}`, { published: ago(n) })));
    await saveItems(application, "b", [2, 4].map((n) => item(`b${n}`, { published: ago(n) })));
    const list = async (options) => {
      const { items, hasMore } = await getItems(application, options);
      return [items.map(({ title }) => title).join(), hasMore];
    };
    assert.deepEqual(await list({ limit: 2 }), ["a1,b2", true]);
    assert.deepEqual(await list({ limit: 2, offset: 2 }), ["a3,b4", true]);
    assert.deepEqual(await list({ limit: 2, offset: 4 }), ["a5", false]);
    assert.deepEqual(await list({ category: "c" }), ["a1,a3,a5", false]);
    assert.deepEqual(await list({ category: "Uncategorized" }), ["b2,b4", false]);
  });

  it("counts the blogs of the Uncategorized bucket", async () => {
    const application = createApplication({ blogrollBlogs: blogs });
    const { body } = await call(apiController.listBlogs, application, { query: { category: "Uncategorized" } });
    assert.deepEqual([body.total, body.items.length], [1, 1]);
    const categories = await call(apiController.listCategories, application);
    assert.deepEqual(categories.body.items, [{ name: "Uncategorized", count: 1 }, { name: "c", count: 1 }]);
  });

  it("writes only what changed, and keeps the first date of an undated post", async () => {
    const application = createApplication({ blogrollBlogs: blogs });
    const collection = application.getBlogrollDb().collection("blogrollItems");
    const posts = [item("one"), item("undated", { published: null }), item("one")];
    assert.equal(await saveItems(application, "a", posts), 2);
    const { published } = collection.docs[1];
    assert.ok(published);
    assert.equal(await saveItems(application, "a", posts), 0);
    assert.equal(collection.writes, 2);
    await saveItems(application, "a", [item("one", { published: collection.docs[0].published, title: "Edited" })]);
    assert.equal(collection.docs[0].title, "Edited");
    assert.equal(collection.docs[1].published, published);
  });

  it("deletes old items, and does not fetch them again", async () => {
    const application = createApplication({ blogrollBlogs: blogs });
    const posts = [item("new", { published: ago(2) }), item("old", { published: ago(9) })];
    await saveItems(application, "a", posts);
    assert.equal(await deleteOldItems(application, 7), 1);
    assert.equal(await saveItems(application, "a", posts, 7), 0);
    assert.deepEqual(docs(application, "blogrollItems").map(({ title }) => title), ["new"]);
  });
});

describe("sync", () => {
  it("fetches a source's blogs and publishes them", async (t) => {
    const feed = {
      version: "https://jsonfeed.org/version/1.1",
      title: "A",
      home_page_url: "https://a.example/",
      items: [
        { id: "1", url: "https://a.example/1", title: "First", content_html: "<p>Hi <b>there</b></p><p>Bye</p>", date_published: ago(1) },
        { id: "2", url: "javascript:alert(1)", content_text: "No title", date_published: ago(2) },
      ],
    };
    t.mock.method(globalThis, "fetch", async () => Response.json(feed));
    const application = createApplication();
    await createSource(application, {
      type: "opml_file",
      name: "Friends",
      opmlContent: `<opml version="2.0"><body><outline text="A" type="rss" xmlUrl="https://a.example/feed.json" htmlUrl="https://a.example/"/></body></opml>`,
    });

    const result = await runFullSync(application);
    assert.deepEqual([result.success, result.sources.success, result.blogs.success, result.items.added], [true, 1, 1, 2]);

    const status = await call(apiController.status, application);
    assert.deepEqual([status.body.blogs.count, status.body.items.count], [1, 2]);

    const response = await call(openFormatsController.items, application, { query: { limit: "1" } });
    assert.equal(response.headers["content-type"], "application/feed+json");
    const body = JSON.parse(response.body);
    assert.equal(body.version, "https://jsonfeed.org/version/1.1");
    assert.equal(body.feed_url, "https://example.com/blogrollapi/feed.json");
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].content_text, "Hi there Bye");
    assert.deepEqual(body.items[0].authors, [{ name: "A", url: "https://a.example/" }]);

    const all = JSON.parse((await call(openFormatsController.items, application)).body);
    assert.equal(all.items[1].url, undefined);

    const opml = await call(openFormatsController.blogs, application);
    assert.equal(opml.headers["content-type"], "text/x-opml");
    assert.match(opml.body, /<outline text="Friends">\s*<outline text="A" type="rss" xmlUrl="https:\/\/a\.example\/feed\.json" htmlUrl="https:\/\/a\.example\/"\/>/);
  });

  it("does not clear items while a sync is running", async () => {
    const application = createApplication({
      blogrollItems: [{ _id: "i", blogId: "a", ...item("one") }],
    });
    const running = runFullSync(application);
    assert.deepEqual(await clearAndResync(application), { skipped: true });
    await running;
    assert.equal(docs(application, "blogrollItems").length, 1);
  });

  it("records a failing feed on its blog", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
    const application = createApplication();
    const blog = await createBlog(application, { title: "A", feedUrl: "https://a.example/feed" });
    assert.equal((await syncBlogItems(application, blog)).success, false);
    const { status, lastError } = await getBlog(application, blog._id);
    assert.deepEqual([status, lastError], ["error", "HTTP 500"]);
  });
});

describe("open data without a database", () => {
  it("answers 503", async () => {
    const application = { ...createApplication(), getBlogrollDb: () => false };
    for (const handler of Object.values(openFormatsController)) {
      assert.equal((await call(handler, application)).statusCode, 503);
    }
  });
});
