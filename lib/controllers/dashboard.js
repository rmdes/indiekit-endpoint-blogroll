/**
 * Dashboard controller
 * @module controllers/dashboard
 */

import { getList } from "../list.js";
import { getSources } from "../storage/sources.js";
import { getBlogs, countBlogs } from "../storage/blogs.js";
import { countItems } from "../storage/items.js";
import { runFullSync, clearAndResync, getSyncStatus } from "../sync/scheduler.js";

/** How long to wait for a sync before saying that it goes on by itself */
const PATIENCE = 20_000;

/**
 * Wait for a sync, but not until the browser or a proxy gives up
 * @param {Promise<object>} sync - Sync that was started
 * @returns {Promise<object>} Result, or that it is still going
 */
async function waitFor(sync) {
  let timer;
  const result = await Promise.race([
    sync,
    new Promise((resolve) => {
      timer = setTimeout(resolve, PATIENCE, { ongoing: true });
    }),
  ]);
  clearTimeout(timer);
  return result;
}

/**
 * Say what a sync did, including what went wrong
 * @param {object} request - Request
 * @param {object} result - Result
 * @param {string} success - Text for a sync that worked
 * @returns {object} Message
 */
function getSyncMessage(request, result, success) {
  const __ = (key, values) => request.__(`blogroll.syncResult.${key}`, values);
  if (result.ongoing) return { type: "success", content: __("ongoing") };
  if (result.skipped) return { type: "warning", content: __("already_running") };
  if (!result.success) {
    return { type: "error", content: __("error", { error: result.error }) };
  }

  const { blogs, sources, items } = result;
  return {
    type: "success",
    content: [
      __(success, { blogs: blogs.success, items: items.added }),
      blogs.failed > 0 && __("blogs_failed", { count: blogs.failed }),
      sources.failed > 0 && __("sources_failed", { count: sources.failed }),
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * Dashboard page
 * GET /
 */
async function get(request, response) {
  const { application } = request.app.locals;

  try {
    const [rawSources, blogs, blogCount, itemCount, syncStatus, errorCount, errors] = await Promise.all([
      getSources(application),
      getBlogs(application, { limit: 10 }),
      countBlogs(application),
      countItems(application),
      getSyncStatus(application),
      countBlogs(application, { includeHidden: true, status: "error" }),
      getList(application, { status: "error" }),
    ]);

    // Convert Date objects to ISO strings for template date filter compatibility
    const sources = rawSources.map((source) => ({
      ...source,
      lastSyncAt: source.lastSyncAt
        ? (source.lastSyncAt instanceof Date
            ? source.lastSyncAt.toISOString()
            : source.lastSyncAt)
        : null,
    }));

    // Extract flash messages for native Indiekit notification banner
    const flash = consumeFlashMessage(request);

    response.render("blogroll-dashboard", {
      title: request.__("blogroll.title"),
      sources,
      recentBlogs: blogs,
      stats: {
        sources: sources.length,
        blogs: blogCount,
        items: itemCount,
        errors: errorCount,
      },
      syncStatus,
      blogsWithErrors: errors.blogs.slice(0, 5),
      baseUrl: request.baseUrl,
      ...flash,
    });
  } catch (error) {
    console.error("[Blogroll] Dashboard error:", error);
    response.status(500).render("error", {
      title: "Error",
      message: "Failed to load dashboard",
    });
  }
}

/**
 * Manual sync trigger
 * POST /sync
 */
async function sync(request, response) {
  const { application } = request.app.locals;

  try {
    const result = await waitFor(
      runFullSync(application, application.blogrollConfig),
    );
    request.session.messages = [getSyncMessage(request, result, "success")];
  } catch (error) {
    console.error("[Blogroll] Manual sync error:", error);
    request.session.messages = [
      { type: "error", content: request.__("blogroll.syncResult.error", { error: error.message }) },
    ];
  }

  response.redirect(request.baseUrl);
}

/**
 * Clear and re-sync
 * POST /clear-resync
 */
async function clearResync(request, response) {
  const { application } = request.app.locals;

  try {
    const result = await waitFor(
      clearAndResync(application, application.blogrollConfig),
    );
    request.session.messages = [getSyncMessage(request, result, "cleared_success")];
  } catch (error) {
    console.error("[Blogroll] Clear resync error:", error);
    request.session.messages = [
      { type: "error", content: request.__("blogroll.syncResult.error", { error: error.message }) },
    ];
  }

  response.redirect(request.baseUrl);
}

/**
 * Status API (for dashboard)
 * GET /api/status (duplicated in api.js for public access)
 */
async function status(request, response) {
  const { application } = request.app.locals;

  try {
    const syncStatus = await getSyncStatus(application);
    response.json(syncStatus);
  } catch (error) {
    console.error("[Blogroll] Status error:", error);
    response.status(500).json({ error: "Failed to fetch status" });
  }
}

/**
 * Extract and clear flash messages from session
 * Returns { success, error } for Indiekit's native notificationBanner
 */
function consumeFlashMessage(request) {
  const result = {};
  if (request.session?.messages?.length) {
    const msg = request.session.messages[0];
    if (msg.type === "success") result.success = msg.content;
    else if (msg.type === "error" || msg.type === "warning") result.error = msg.content;
    request.session.messages = null;
  }
  return result;
}

export const dashboardController = {
  get,
  sync,
  clearResync,
  status,
};
