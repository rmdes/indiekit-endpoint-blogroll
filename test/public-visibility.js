import assert from "node:assert";
import { describe, it } from "node:test";

import { ObjectId } from "mongodb";

import { apiController } from "../lib/controllers/api.js";
import { openFormatsController } from "../lib/controllers/open-formats.js";
import { getBlog } from "../lib/storage/blogs.js";
import { call as request, createApplication } from "./support/database.js";

/**
 * A hidden or deleted blog, and its items, must never reach a public route
 * (Strix pentest of 2026-10-27, #20). The in-memory collections evaluate the
 * queries the storage layer builds, so these tests fail if any public path
 * forgets the visibility predicate — not just the one the report named.
 */

const id = () => new ObjectId();
const visible = { _id: id(), title: "Visible", category: "c", status: "active", hidden: false };
const hidden = { _id: id(), title: "Hidden", category: "c", status: "active", hidden: true };
// microsub sync and older data can leave a deleted blog without hidden: true
const deleted = { _id: id(), title: "Deleted", category: "c", status: "deleted", hidden: false };
const feedId = id();
const hiddenMicrosub = {
  _id: id(),
  title: "Hidden microsub",
  category: "c",
  status: "active",
  hidden: true,
  source: "microsub",
  microsubFeedId: feedId,
};
const deletedMicrosub = { ...hiddenMicrosub, _id: id(), title: "Deleted microsub", hidden: false, status: "deleted" };
const visibleMicrosub = { ...hiddenMicrosub, _id: id(), title: "Visible microsub", hidden: false, microsubFeedId: id() };

const data = {
  blogrollBlogs: [visible, hidden, deleted, hiddenMicrosub, deletedMicrosub, visibleMicrosub],
  blogrollItems: [visible, hidden, deleted].map((b) => ({
    _id: id(),
    blogId: b._id,
    title: `${b.title} item`,
    published: "2026-10-01T00:00:00.000Z",
  })),
  microsub_items: [
    { _id: id(), feedId, name: "Microsub item", published: "2026-10-01T00:00:00.000Z" },
    { _id: id(), feedId: visibleMicrosub.microsubFeedId, name: "Visible microsub item", published: "2026-10-01T00:00:00.000Z" },
  ],
};

const application = createApplication(data);
const call = (handler, options) => request(handler, application, options);

const titles = (items) => items.map((i) => i.title).sort();
const removed = [hidden, deleted, hiddenMicrosub, deletedMicrosub];

describe("public blog detail", () => {
  it("serves a visible blog with its items", async () => {
    const response = await call(apiController.getBlog, { params: { id: String(visible._id) } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(titles(response.body.items), ["Visible item"]);
  });

  for (const blog of removed) {
    it(`returns 404 for ${blog.title}`, async () => {
      const response = await call(apiController.getBlog, { params: { id: String(blog._id) } });
      assert.equal(response.statusCode, 404, JSON.stringify(response.body));
    });
  }
});

describe("public item listing", () => {
  it("lists only items of visible blogs", async () => {
    const response = await call(apiController.listItems);
    assert.deepEqual(titles(response.body.items), ["Visible item", "Visible microsub item"]);
  });

  it("returns only that blog's items for ?blog=", async () => {
    for (const [blog, expected] of [
      [visible, ["Visible item"]],
      [visibleMicrosub, ["Visible microsub item"]],
    ]) {
      const response = await call(apiController.listItems, { query: { blog: String(blog._id) } });
      assert.deepEqual(titles(response.body.items), expected);
    }
  });

  for (const blog of removed) {
    it(`returns no items for ?blog=${blog.title}`, async () => {
      const response = await call(apiController.listItems, { query: { blog: String(blog._id) } });
      assert.deepEqual(response.body.items, []);
    });
  }
});

describe("public blog listing, categories and OPML", () => {
  it("lists only visible blogs", async () => {
    const response = await call(apiController.listBlogs);
    assert.deepEqual(titles(response.body.items), ["Visible", "Visible microsub"]);
    assert.equal(response.body.total, 2);
  });

  it("counts only visible blogs per category", async () => {
    const response = await call(apiController.listCategories);
    assert.deepEqual(response.body.items, [{ name: "c", count: 2 }]);
  });

  it("exports only visible blogs as OPML", async () => {
    for (const [handler, params] of [
      [apiController.exportOpml, {}],
      [apiController.exportOpmlCategory, { category: "c" }],
      [openFormatsController.blogs, {}],
    ]) {
      const response = await call(handler, { params });
      assert.match(response.body, /Visible/);
      for (const blog of removed) assert.doesNotMatch(response.body, new RegExp(blog.title));
    }
  });
});

describe("public JSON Feed", () => {
  it("lists only items of visible blogs", async () => {
    const { body } = await call(openFormatsController.items);
    assert.deepEqual(titles(JSON.parse(body).items), ["Visible item", "Visible microsub item"]);
  });
});

describe("admin lookup", () => {
  it("still sees hidden and deleted blogs", async () => {
    for (const blog of removed) {
      assert.equal((await getBlog(application, blog._id))?.title, blog.title);
    }
  });
});
