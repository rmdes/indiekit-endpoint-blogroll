/**
 * Blog storage operations
 * @module storage/blogs
 */

import { newId, toId } from "./id.js";

/**
 * Bucket shown for blogs with no category. The frontend builds its tabs from
 * categories, so a blog without one used to be silently unreachable — ingested,
 * stored, and invisible. Grouping them under a named bucket instead means every
 * blog is always browsable, whatever gaps a future sync path leaves.
 * Matches the spelling already used by generateOpml().
 */
export const UNCATEGORIZED = "Uncategorized";

/**
 * Blog fields a user may edit by hand. Once edited, sync must not overwrite
 * them — see manualFields handling in upsertBlog().
 */
export const LOCKABLE_FIELDS = ["title", "category", "siteUrl"];

/**
 * The single rule for what the public may see: not deleted, not hidden.
 * Every public read path builds its query from this, so a blog removed from
 * view can't be served by one route that forgot a filter (it used to be,
 * through /api/blogs/:id). Admin reads use getBlog() and includeHidden.
 * @returns {object} Filter
 */
export function publicBlogFilter() {
  return { status: { $ne: "deleted" }, hidden: { $ne: true } };
}

/**
 * Match a category as getCategories() names it: its bucket for blogs without
 * one covers empty, null and missing values.
 * @param {string} [category] - Category
 * @returns {object} Filter
 */
export function categoryFilter(category) {
  if (!category) return {};
  return category === UNCATEGORIZED
    ? { $or: [{ category: "" }, { category: null }] }
    : { category };
}

/**
 * Get collection reference
 * @param {object} application - Application instance
 * @returns {Collection} MongoDB collection
 */
function getCollection(application) {
  const db = application.getBlogrollDb();
  return db.collection("blogrollBlogs");
}

/**
 * Get all blogs
 * @param {object} application - Application instance
 * @param {object} options - Query options
 * @returns {Promise<Array>} Blogs
 */
export async function getBlogs(application, options = {}) {
  const collection = getCollection(application);
  const { category, sourceId, includeHidden = false, limit = 100, offset = 0 } = options;

  const query = includeHidden ? { status: { $ne: "deleted" } } : publicBlogFilter();
  Object.assign(query, categoryFilter(category));
  if (sourceId) query.sourceId = toId(sourceId);
  if (options.source) query.source = options.source;

  // Default sort: pinned first, then alphabetical
  // "recent" sort: pinned first, then by last fetch time (newest first)
  const sortOrder =
    options.sort === "recent"
      ? { pinned: -1, lastFetchAt: -1, title: 1 }
      : { pinned: -1, title: 1 };

  const blogs = await collection
    .find(query)
    .sort(sortOrder)
    .limit(offset + limit)
    .toArray();
  return blogs.slice(offset);
}

/**
 * Count blogs
 * @param {object} application - Application instance
 * @param {object} options - Query options
 * @returns {Promise<number>} Count
 */
export async function countBlogs(application, options = {}) {
  const collection = getCollection(application);
  const { category, source, status, includeHidden = false } = options;

  const query = includeHidden ? { status: { $ne: "deleted" } } : publicBlogFilter();
  Object.assign(query, categoryFilter(category));
  if (status) query.status = status;
  if (source) query.source = source;

  return collection.countDocuments(query);
}

/**
 * Get blog by ID
 * @param {object} application - Application instance
 * @param {string|ObjectId} id - Blog ID
 * @returns {Promise<object|null>} Blog or null
 */
export async function getBlog(application, id) {
  const collection = getCollection(application);
  const objectId = toId(id);
  return collection.findOne({ _id: objectId });
}

/**
 * Get blog by ID, only if the public may see it
 * @param {object} application - Application instance
 * @param {string|ObjectId} id - Blog ID
 * @returns {Promise<object|null>} Blog or null when missing, hidden or deleted
 */
export async function getPublicBlog(application, id) {
  const collection = getCollection(application);
  const objectId = toId(id);
  return collection.findOne({ _id: objectId, ...publicBlogFilter() });
}

/**
 * Get blog by feed URL
 * @param {object} application - Application instance
 * @param {string} feedUrl - Feed URL
 * @returns {Promise<object|null>} Blog or null
 */
export async function getBlogByFeedUrl(application, feedUrl) {
  const collection = getCollection(application);
  return collection.findOne({ feedUrl, status: { $ne: "deleted" } });
}

/**
 * Create a new blog
 * @param {object} application - Application instance
 * @param {object} data - Blog data
 * @returns {Promise<object>} Created blog
 */
export async function createBlog(application, data) {
  const collection = getCollection(application);
  const now = new Date().toISOString();

  const blog = {
    _id: newId(),
    sourceId: toId(data.sourceId) || null,
    title: data.title,
    description: data.description || null,
    feedUrl: data.feedUrl,
    siteUrl: data.siteUrl || null,
    feedType: data.feedType || "rss",
    category: data.category || "",
    tags: data.tags || [],
    photo: data.photo || null,
    author: data.author || null,
    status: "active",
    lastFetchAt: null,
    lastItemAt: null,
    lastError: null,
    itemCount: 0,
    pinned: data.pinned || false,
    hidden: data.hidden || false,
    notes: data.notes || null,
    createdAt: now,
    updatedAt: now,
  };

  await collection.insertOne(blog);
  return blog;
}

/**
 * Update a blog
 * @param {object} application - Application instance
 * @param {string|ObjectId} id - Blog ID
 * @param {object} data - Update data
 * @returns {Promise<object|null>} Updated blog
 */
export async function updateBlog(application, id, data) {
  const collection = getCollection(application);
  const objectId = toId(id);

  const update = {
    ...data,
    updatedAt: new Date().toISOString(),
  };

  // Remove fields that shouldn't be updated directly
  delete update._id;
  delete update.createdAt;

  return collection.findOneAndUpdate(
    { _id: objectId },
    { $set: update },
    { returnDocument: "after" }
  );
}

/**
 * Delete a blog and its items (soft delete)
 * Marks blog as deleted so sync won't recreate it.
 * @param {object} application - Application instance
 * @param {string|ObjectId} id - Blog ID
 * @returns {Promise<boolean>} Success
 */
export async function deleteBlog(application, id) {
  const db = application.getBlogrollDb();
  const objectId = toId(id);

  // Delete items for this blog
  await db.collection("blogrollItems").deleteMany({ blogId: objectId });

  // Soft delete: mark as deleted so upsertBlog won't recreate it
  const result = await db.collection("blogrollBlogs").updateOne(
    { _id: objectId },
    {
      $set: {
        status: "deleted",
        hidden: true,
        deletedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }
  );
  return result.modifiedCount > 0;
}

/**
 * Update blog fetch status
 * @param {object} application - Application instance
 * @param {string|ObjectId} id - Blog ID
 * @param {object} status - Fetch status
 */
export async function updateBlogStatus(application, id, status) {
  const collection = getCollection(application);
  const objectId = toId(id);

  const update = {
    updatedAt: new Date().toISOString(),
  };

  if (status.success) {
    update.status = "active";
    update.lastFetchAt = new Date().toISOString();
    update.lastError = null;
    if (status.itemCount !== undefined) {
      update.itemCount = status.itemCount;
    }
    if (status.lastItemAt) update.lastItemAt = status.lastItemAt;
    if (status.title) update.title = status.title;
    if (status.photo) update.photo = status.photo;
    if (status.siteUrl) update.siteUrl = status.siteUrl;
  } else {
    update.status = "error";
    update.lastError = status.error;
  }

  return collection.updateOne({ _id: objectId }, { $set: update });
}

/**
 * Get categories with counts
 * @param {object} application - Application instance
 * @returns {Promise<Array>} Categories with counts
 */
export async function getCategories(application) {
  const blogs = await getCollection(application).find(publicBlogFilter()).toArray();
  // Empty, null and missing categories all collapse into one visible bucket
  // rather than being filtered out of the tab list entirely.
  const groups = Map.groupBy(blogs, ({ category }) => category || UNCATEGORIZED);

  return [...groups]
    .map(([_id, { length }]) => ({ _id, count: length }))
    .sort((a, b) => (a._id < b._id ? -1 : 1));
}

/**
 * Upsert a blog (for OPML sync)
 * @param {object} application - Application instance
 * @param {object} data - Blog data
 * @returns {Promise<object>} Result with upserted flag
 */
export async function upsertBlog(application, data) {
  const collection = getCollection(application);
  const now = new Date().toISOString();

  // Skip if a blog with this feedUrl was soft-deleted
  const deleted = await collection.findOne({
    feedUrl: data.feedUrl,
    status: "deleted",
  });
  if (deleted) {
    return { upserted: false, modified: false, skippedDeleted: true };
  }

  // Build $set with base fields
  const setFields = {
    title: data.title,
    siteUrl: data.siteUrl,
    feedType: data.feedType,
    category: data.category,
    sourceId: toId(data.sourceId) || null,
    updatedAt: now,
  };

  // A blog is listed once, however many sources have it: the first one that
  // brought it keeps it up to date, and one added by hand stays as it is
  const known = await collection
    .find({ feedUrl: data.feedUrl, status: { $ne: "deleted" } })
    .toArray();
  const existing = known.find(
    ({ sourceId, source }) =>
      String(sourceId || "") === String(data.sourceId || "") ||
      source === "microsub-webhook",
  );
  if (known.length > 0 && !existing) {
    return { upserted: false, modified: false };
  }

  // Fields the user has edited by hand are theirs to keep: drop them from $set
  // so a resync cannot silently revert the edit. Clearing the field in the UI
  // removes it from manualFields, handing control back to the source.
  for (const field of existing?.manualFields || []) {
    delete setFields[field];
  }

  // Conditionally add microsub/optional fields to $set when provided
  if (data.source !== undefined) setFields.source = data.source;
  if (data.microsubFeedId !== undefined) setFields.microsubFeedId = data.microsubFeedId;
  if (data.microsubChannelId !== undefined) setFields.microsubChannelId = data.microsubChannelId;
  if (data.microsubChannelName !== undefined) setFields.microsubChannelName = data.microsubChannelName;
  if (data.skipItemFetch !== undefined) setFields.skipItemFetch = data.skipItemFetch;
  if (data.photo !== undefined) setFields.photo = data.photo;
  if (data.lastFetchAt !== undefined) setFields.lastFetchAt = data.lastFetchAt;
  if (data.lastItemAt !== undefined) setFields.lastItemAt = data.lastItemAt;
  if (data.status !== undefined) setFields.status = data.status;
  if (data.lastError !== undefined) setFields.lastError = data.lastError;

  if (existing) {
    const result = await collection.updateOne(
      { _id: existing._id },
      { $set: setFields }
    );
    return { upserted: false, modified: result.modifiedCount > 0 };
  }

  await collection.insertOne({
    _id: newId(),
    feedUrl: data.feedUrl,
    description: null,
    tags: [],
    author: null,
    lastError: null,
    itemCount: 0,
    pinned: false,
    hidden: false,
    notes: null,
    createdAt: now,
    source: null,
    microsubFeedId: null,
    microsubChannelId: null,
    microsubChannelName: null,
    skipItemFetch: false,
    photo: null,
    lastFetchAt: null,
    lastItemAt: null,
    status: "active",
    ...setFields,
  });
  return { upserted: true, modified: false };
}

/**
 * Remove the copies of blogs that several sources brought before 1.3.0. Keeps
 * the one added or changed by hand, or else the oldest.
 * @param {object} application - Application instance
 * @returns {Promise<number>} Number of copies removed
 */
export async function removeCopies(application) {
  const collection = getCollection(application);
  const blogs = (
    await collection.find({ status: { $ne: "deleted" } }).toArray()
  ).filter(({ feedUrl }) => feedUrl);
  const byHand = ({ sourceId, manualFields, hidden, pinned, notes }) =>
    Boolean(!sourceId || manualFields?.length || hidden || pinned || notes);

  const copies = [...Map.groupBy(blogs, ({ feedUrl }) => feedUrl).values()]
    .flatMap((same) =>
      same
        .toSorted(
          (a, b) =>
            byHand(b) - byHand(a) ||
            String(a.createdAt).localeCompare(String(b.createdAt)),
        )
        .slice(1),
    )
    .map(({ _id }) => _id);
  if (copies.length === 0) return 0;

  await application
    .getBlogrollDb()
    .collection("blogrollItems")
    .deleteMany({ blogId: { $in: copies } });
  await collection.deleteMany({ _id: { $in: copies } });
  return copies.length;
}
