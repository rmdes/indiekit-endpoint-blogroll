/**
 * Item storage operations
 * @module storage/items
 *
 * IMPORTANT: This module handles items from TWO sources:
 * - Regular blogs: items stored in blogrollItems collection
 * - Microsub blogs: items queried from microsub_items collection (no duplication)
 */

import { isDeepStrictEqual } from "node:util";

import { getMicrosubItemsForBlog } from "../sync/microsub.js";
import { categoryFilter, publicBlogFilter } from "./blogs.js";
import { newId, toId } from "./id.js";

/**
 * Get collection reference
 * @param {object} application - Application instance
 * @returns {Collection} MongoDB collection
 */
function getCollection(application) {
  const db = application.getBlogrollDb();
  return db.collection("blogrollItems");
}

/**
 * Get items with optional filtering
 * Combines items from blogrollItems (regular blogs) and microsub_items (Microsub blogs)
 * @param {object} application - Application instance
 * @param {object} options - Query options
 * @returns {Promise<Array>} Items with blog info
 */
export async function getItems(application, options = {}) {
  const db = application.getBlogrollDb();
  const { blogId, category, limit = 50, offset = 0 } = options;

  // Public listing: only items of blogs the public may see (publicBlogFilter)
  const blogs = await db
    .collection("blogrollBlogs")
    .find({
      ...publicBlogFilter(),
      ...categoryFilter(category),
      ...(blogId && { _id: toId(blogId) }),
    })
    .toArray();
  const [microsubBlogs, regularBlogs] = [true, false].map((wanted) =>
    blogs.filter(({ source }) => (source === "microsub") === wanted)
  );

  // The newest items up to the end of this page are enough to build it, however
  // many come from Microsub
  const enough = offset + limit + 1;
  const blogsById = new Map(regularBlogs.map((blog) => [String(blog._id), blog]));
  const regularItems = (
    await db
      .collection("blogrollItems")
      .find({ blogId: { $in: regularBlogs.map(({ _id }) => _id) } })
      .sort({ published: -1 })
      .limit(enough)
      .toArray()
  ).map((item) => ({ ...item, blog: blogsById.get(String(item.blogId)) }));

  const microsubItems = [];
  for (const blog of microsubBlogs) {
    const items = await getMicrosubItemsForBlog(application, blog, blogId ? enough : 100);
    microsubItems.push(...items.map((item) => ({ ...item, blog })));
  }

  // Combine and sort all items by published date
  const allItems = [...regularItems, ...microsubItems];
  allItems.sort((a, b) => {
    const dateA = a.published ? new Date(a.published) : new Date(0);
    const dateB = b.published ? new Date(b.published) : new Date(0);
    return dateB - dateA;
  });

  // Apply pagination
  const paginatedItems = allItems.slice(offset, offset + limit + 1);
  const hasMore = paginatedItems.length > limit;
  if (hasMore) paginatedItems.pop();

  return { items: paginatedItems, hasMore };
}

/**
 * Get items for a specific blog
 * Handles both regular blogs (blogrollItems) and Microsub blogs (microsub_items)
 * @param {object} application - Application instance
 * @param {string|ObjectId} blogId - Blog ID
 * @param {number} limit - Max items
 * @param {object} blog - Optional blog document (to avoid extra lookup)
 * @returns {Promise<Array>} Items
 */
export async function getItemsForBlog(application, blogId, limit = 20, blog = null) {
  const db = application.getBlogrollDb();
  const objectId = toId(blogId);

  // Get blog if not provided
  if (!blog) {
    blog = await db.collection("blogrollBlogs").findOne({ _id: objectId });
  }

  // For Microsub-sourced blogs, query microsub_items directly
  if (blog?.source === "microsub" && blog.microsubFeedId) {
    return getMicrosubItemsForBlog(application, blog, limit);
  }

  // For regular blogs, query blogrollItems
  const collection = getCollection(application);
  return collection
    .find({ blogId: objectId })
    .sort({ published: -1 })
    .limit(limit)
    .toArray();
}

// Retention period for item counts (match Microsub retention)
const ITEM_RETENTION_DAYS = 30;

/**
 * Count items (including Microsub items)
 * Only counts items within the retention period
 * @param {object} application - Application instance
 * @param {object} options - Query options
 * @returns {Promise<number>} Count
 */
export async function countItems(application, options = {}) {
  const db = application.getBlogrollDb();

  // Calculate cutoff date for counting
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - ITEM_RETENTION_DAYS);

  // Count regular items (within retention period)
  const regularQuery = { published: { $gte: cutoffDate.toISOString() } };
  if (options.blogId) {
    regularQuery.blogId = toId(options.blogId);
  }
  const regularCount = await db.collection("blogrollItems").countDocuments(regularQuery);

  // Count Microsub items, whose dates are Date objects, for microsub-sourced blogs (within retention period)
  let microsubCount = 0;
  const itemsCollection = application.collections?.get("microsub_items");

  if (itemsCollection) {
    if (options.blogId) {
      // Count for specific blog
      const blog = await db.collection("blogrollBlogs").findOne({ _id: toId(options.blogId) });
      if (blog?.source === "microsub" && blog.microsubFeedId) {
        microsubCount = await itemsCollection.countDocuments({
          feedId: toId(blog.microsubFeedId),
          published: { $gte: cutoffDate },
        });
      }
    } else {
      // Count all Microsub items from blogroll-associated feeds
      const microsubBlogs = await db
        .collection("blogrollBlogs")
        .find({ source: "microsub", microsubFeedId: { $exists: true } })
        .toArray();

      const feedIds = microsubBlogs
        .map((b) => b.microsubFeedId)
        .filter(Boolean)
        .map((id) => toId(id));

      if (feedIds.length > 0) {
        microsubCount = await itemsCollection.countDocuments({
          feedId: { $in: feedIds },
          published: { $gte: cutoffDate },
        });
      }
    }
  }

  return regularCount + microsubCount;
}

/**
 * Save the items of a blog's feed
 * @param {object} application - Application instance
 * @param {string|ObjectId} blogId - Blog ID
 * @param {Array} items - Items in the feed
 * @param {number} [maxAgeDays] - Leave out new items older than this
 * @returns {Promise<number>} Number of items added
 */
export async function saveItems(application, blogId, items, maxAgeDays = Infinity) {
  const collection = getCollection(application);
  const now = new Date().toISOString();
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const stored = await collection.find({ blogId }).toArray();
  const storedByUid = new Map(stored.map((item) => [item.uid, item]));
  const added = [];

  // A feed may list an item twice
  for (const [uid, data] of new Map(items.map((item) => [item.uid, item]))) {
    const existing = storedByUid.get(uid);
    const item = {
      url: data.url ?? null,
      title: data.title,
      content: data.content,
      summary: data.summary,
      // A post without a date keeps the one it was first seen on
      published: data.published ?? existing?.published ?? now,
      updated: data.updated ?? null,
      author: data.author ?? null,
      photo: data.photo ?? null,
      categories: data.categories || [],
    };

    if (!existing) {
      if (new Date(item.published) >= cutoff) {
        added.push({ _id: newId(), blogId, uid, ...item, fetchedAt: now });
      }
    } else if (Object.keys(item).some((key) => !isDeepStrictEqual(item[key], existing[key]))) {
      await collection.updateOne(
        { _id: existing._id },
        { $set: { ...item, fetchedAt: now } }
      );
    }
  }

  if (added.length > 0) await collection.insertMany(added);
  return added.length;
}

/**
 * Delete items for a blog
 * @param {object} application - Application instance
 * @param {string|ObjectId} blogId - Blog ID
 * @returns {Promise<number>} Deleted count
 */
export async function deleteItemsForBlog(application, blogId) {
  const collection = getCollection(application);
  const objectId = toId(blogId);

  const result = await collection.deleteMany({ blogId: objectId });
  return result.deletedCount;
}

/**
 * Delete old items beyond retention period
 * This encourages discovery by showing only recent content
 * @param {object} application - Application instance
 * @param {number} maxAgeDays - Max age in days (default 7)
 * @returns {Promise<number>} Deleted count
 */
export async function deleteOldItems(application, maxAgeDays = 7) {
  const collection = getCollection(application);
  // Dates are stored as text, which a Date object never compares with
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();

  const result = await collection.deleteMany({
    published: { $lt: cutoff },
  });

  if (result.deletedCount > 0) {
    console.log(`[Blogroll] Cleaned up ${result.deletedCount} items older than ${maxAgeDays} days`);
  }

  return result.deletedCount;
}
