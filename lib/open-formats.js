/**
 * Feeds are written by other people: only a web address may become a link, and
 * parsing it encodes any quote that could end an HTML attribute
 */
const webUrl = (url) =>
  /^https?:\/\//i.test(url ?? "") ? URL.parse(url)?.href : undefined;

/**
 * Posts as JSON Feed. Each has the summary, not the whole post: that is for
 * the blog it links to.
 * @param {Array} items - Items with their blog
 * @param {object} meta - Title, feedUrl and homePageUrl
 * @returns {object} JSON Feed
 * @see {@link https://jsonfeed.org/version/1.1}
 */
export const jsonFeed = (items, { title, feedUrl, homePageUrl }) => ({
  version: "https://jsonfeed.org/version/1.1",
  title,
  home_page_url: homePageUrl,
  feed_url: feedUrl,
  items: items.map(({ _id, url, title, summary, published, blog }) => ({
    id: String(_id),
    url: webUrl(url),
    title,
    content_text: summary || title,
    date_published: published,
    authors: [
      { name: blog.title, url: webUrl(blog.siteUrl), avatar: webUrl(blog.photo) },
    ],
  })),
});
