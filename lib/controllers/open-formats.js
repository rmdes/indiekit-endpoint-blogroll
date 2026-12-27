import { jsonFeed } from "../open-formats.js";
import { getBlogs } from "../storage/blogs.js";
import { getItems } from "../storage/items.js";
import { generateOpml } from "../sync/opml.js";

const title = "Blogroll";

/**
 * The same data as the JSON API, in formats other software already reads
 */
export const openFormatsController = {
  /**
   * Posts, newest first, as JSON Feed
   * GET /feed.json
   * Query params: limit (default 50, at most 200)
   */
  async items(request, response) {
    const { application } = request.app.locals;
    if (!application.getBlogrollDb()) {
      return response.status(503).json({ error: "Database not available" });
    }

    const limit = Math.min(Math.max(Number.parseInt(request.query.limit, 10) || 50, 1), 200);
    const { items } = await getItems(application, { limit });

    response.type("application/feed+json").send(
      JSON.stringify(
        jsonFeed(items, {
          title,
          feedUrl: new URL(`${request.baseUrl}/feed.json`, application.url).href,
          homePageUrl: application.url,
        }),
      ),
    );
  },

  /**
   * Blogs, as an OPML subscription list
   * GET /subscriptions.opml
   */
  async blogs(request, response) {
    const { application } = request.app.locals;
    if (!application.getBlogrollDb()) {
      return response.status(503).json({ error: "Database not available" });
    }

    const blogs = await getBlogs(application, { limit: 1000 });
    response.type("text/x-opml").send(generateOpml(blogs, title));
  },
};
