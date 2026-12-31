/**
 * Background sync scheduler
 * @module sync/scheduler
 */

import { getSources } from "../storage/sources.js";
import { getBlogs, countBlogs, removeCopies } from "../storage/blogs.js";
import { countItems, deleteOldItems } from "../storage/items.js";
import { syncOpmlSource } from "./opml.js";
import { syncMicrosubSource } from "./microsub.js";
import { syncFeedlandSource } from "./feedland.js";
import { syncBlogItems } from "./feed.js";

/** Feeds to read at the same time: one after the other, a few slow ones hold up all */
const FEEDS_AT_ONCE = 5;

let isRunning = false;

/**
 * Run full sync of all sources and blogs
 * @param {object} application - Application instance
 * @param {object} options - Sync options
 * @returns {Promise<object>} Sync results
 */
export async function runFullSync(application, options = {}) {
  const {
    maxItemsPerBlog = 50,
    fetchTimeout = 15000,
    maxItemAge = 7, // days - encourage discovery with fresh content
  } = options;

  if (isRunning) {
    console.log("[Blogroll] Sync already running, skipping");
    return { skipped: true };
  }

  isRunning = true;
  console.log("[Blogroll] Starting full sync...");
  const startTime = Date.now();

  try {
    // First, clean up old items to encourage discovery
    const deletedItems = await deleteOldItems(application, maxItemAge);

    // Sync all enabled sources (OPML, JSON, Microsub)
    await removeCopies(application);
    const sources = await getSources(application);
    const enabledSources = sources.filter(
      (s) => s.enabled && ["opml_url", "opml_file", "json_feed", "microsub", "feedland"].includes(s.type)
    );

    let sourcesSuccess = 0;
    let sourcesFailed = 0;

    for (const source of enabledSources) {
      try {
        let result;
        if (source.type === "microsub") {
          result = await syncMicrosubSource(application, source);
        } else if (source.type === "feedland") {
          result = await syncFeedlandSource(application, source);
        } else {
          result = await syncOpmlSource(application, source);
        }
        if (result.success) sourcesSuccess++;
        else sourcesFailed++;
      } catch (error) {
        console.error(`[Blogroll] Source sync failed (${source.name}):`, error.message);
        sourcesFailed++;
      }
    }

    // Sync all non-hidden blogs (skip microsub blogs - their items come from Microsub)
    const blogs = await getBlogs(application, { includeHidden: false, limit: 1000 });

    let blogsSuccess = 0;
    let blogsFailed = 0;
    let blogsSkipped = 0;
    let newItems = 0;

    const syncOne = async (blog) => {
      // Skip microsub blogs - items are served directly from microsub_items
      if (blog.source === "microsub" || blog.skipItemFetch) {
        blogsSkipped++;
        return;
      }

      try {
        const result = await syncBlogItems(application, blog, {
          maxItems: maxItemsPerBlog,
          timeout: fetchTimeout,
          maxItemAge,
        });

        if (result.success) {
          blogsSuccess++;
          newItems += result.added || 0;
        } else {
          blogsFailed++;
        }
      } catch (error) {
        console.error(`[Blogroll] Blog sync failed (${blog.title}):`, error.message);
        blogsFailed++;
      }
    };

    const queue = [...blogs];
    await Promise.all(
      Array.from({ length: FEEDS_AT_ONCE }, async () => {
        while (queue.length > 0) await syncOne(queue.shift());
      })
    );

    if (blogsSkipped > 0) {
      console.log(`[Blogroll] Skipped ${blogsSkipped} Microsub blogs (items served from Microsub)`);
    }

    const duration = Date.now() - startTime;

    // Update sync stats in meta collection
    const db = application.getBlogrollDb();
    await db.collection("blogrollMeta").replaceOne(
      { key: "syncStats" },
      {
        key: "syncStats",
        lastFullSync: new Date().toISOString(),
        duration,
        sources: {
          total: enabledSources.length,
          success: sourcesSuccess,
          failed: sourcesFailed,
        },
        blogs: {
          total: blogs.length,
          success: blogsSuccess,
          failed: blogsFailed,
        },
        items: {
          added: newItems,
          deleted: deletedItems,
        },
      },
      { upsert: true }
    );

    console.log(
      `[Blogroll] Full sync complete in ${duration}ms: ` +
        `${sourcesSuccess}/${enabledSources.length} sources, ` +
        `${blogsSuccess}/${blogs.length} blogs, ` +
        `${newItems} new items, ${deletedItems} old items removed`
    );

    return {
      success: true,
      duration,
      sources: { total: enabledSources.length, success: sourcesSuccess, failed: sourcesFailed },
      blogs: { total: blogs.length, success: blogsSuccess, failed: blogsFailed },
      items: { added: newItems, deleted: deletedItems },
    };
  } catch (error) {
    console.error("[Blogroll] Full sync failed:", error.message);
    return { success: false, error: error.message };
  } finally {
    isRunning = false;
  }
}

/**
 * Get sync status
 * @param {object} application - Application instance
 * @returns {Promise<object>} Status info
 */
export async function getSyncStatus(application) {
  const db = application.getBlogrollDb();

  const [blogCount, itemCount, syncStats] = await Promise.all([
    countBlogs(application),
    countItems(application),
    db.collection("blogrollMeta").findOne({ key: "syncStats" }),
  ]);

  // Convert Date to ISO string for template date filter compatibility
  const lastSync = syncStats?.lastFullSync
    ? (syncStats.lastFullSync instanceof Date
        ? syncStats.lastFullSync.toISOString()
        : syncStats.lastFullSync)
    : null;

  return {
    status: "ok",
    isRunning,
    blogs: { count: blogCount },
    items: { count: itemCount },
    lastSync,
    lastSyncStats: syncStats || null,
  };
}

/**
 * Clear all data and resync
 * @param {object} application - Application instance
 * @param {object} options - Options
 * @returns {Promise<object>} Result
 */
export async function clearAndResync(application, options = {}) {
  // The sync this needs would be skipped, leaving the blogroll empty
  if (isRunning) {
    console.log("[Blogroll] Sync already running, not clearing");
    return { skipped: true };
  }

  const db = application.getBlogrollDb();

  console.log("[Blogroll] Clearing all items for resync...");

  // Clear all items (but keep blogs and sources)
  await db.collection("blogrollItems").deleteMany({});

  // Reset blog item counts and status (skip soft-deleted blogs)
  await db.collection("blogrollBlogs").updateMany(
    { status: { $ne: "deleted" } },
    {
      $set: {
        itemCount: 0,
        lastFetchAt: null,
        status: "active",
        lastError: null,
      },
    }
  );

  // Run full sync
  return runFullSync(application, options);
}

/**
 * Start background sync scheduler
 * @param {object} Indiekit - Indiekit instance
 * @param {object} options - Options
 * @returns {Function} Stops the scheduler
 */
export function startSync(Indiekit, options) {
  const { syncInterval, maxItemAge = 7 } = options;
  const { application } = Indiekit.config;

  // Indiekit opens the database after plug-ins initialise, so look for it at
  // each run
  const sync = async () => {
    if (application.getBlogrollDb()) {
      await runFullSync(application, { ...options, maxItemAge });
    }
  };

  // Initial sync after short delay (let server start up)
  const timeout = setTimeout(sync, 15000);
  const interval = setInterval(sync, syncInterval);

  console.log(
    `[Blogroll] Scheduler started (interval: ${Math.round(syncInterval / 60000)}min, item retention: ${maxItemAge} days)`
  );

  return () => {
    clearTimeout(timeout);
    clearInterval(interval);
  };
}
