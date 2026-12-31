import { getBlogs, UNCATEGORIZED } from "./storage/blogs.js";

const PAGE_SIZE = 20;

/** Ways to filter the list, and which blogs each shows */
const FILTERS = {
  all: () => true,
  active: ({ status }) => status === "active",
  error: ({ status }) => status === "error",
  pending: ({ status }) => status === "pending",
  hidden: ({ hidden }) => Boolean(hidden),
};

const getCategory = ({ category }) => category || UNCATEGORIZED;
const asText = (value) => (typeof value === "string" ? value.trim() : "");

const getQuery = ({ status, category, q, page }) =>
  `?${new URLSearchParams({
    ...(status !== "all" && { status }),
    ...(category && { category }),
    ...(q && { q }),
    ...(page > 1 && { page }),
  })}`;

/**
 * Get links to the pages of the list, for Indiekit’s pagination component
 * @param {number} page - Current page
 * @param {number} last - Last page
 * @param {object} filters - Filters in use
 * @returns {object} Links
 */
function getPages(page, last, filters) {
  if (last === 1) return {};

  const link = (number) => ({ href: getQuery({ ...filters, page: number }) });
  const shown = Array.from({ length: last }, (_, index) => index + 1).filter(
    (number) => number === 1 || number === last || Math.abs(number - page) <= 2,
  );
  return {
    ...(page > 1 && { previous: link(page - 1) }),
    ...(page < last && { next: link(page + 1) }),
    items: shown.flatMap((number, index) => [
      ...(index > 0 && number - shown[index - 1] > 1 ? [{ divider: true }] : []),
      { ...link(number), text: number, current: number === page },
    ]),
  };
}

/**
 * Get one page of the blogs, pinned ones first, then by name
 * @param {object} application - Application instance
 * @param {object} [query] - Query of the request: status, category, q and page
 * @returns {Promise<object>} Blogs, and what the list can be filtered by
 */
export async function getList(application, query = {}) {
  const status = Object.hasOwn(FILTERS, String(query.status)) ? query.status : "all";
  const category = asText(query.category);
  const q = asText(query.q);

  const all = await getBlogs(application, {
    includeHidden: true,
    limit: 100_000,
  });
  const found = all.filter(
    (blog) =>
      (!category || getCategory(blog) === category) &&
      `${blog.title} ${blog.feedUrl} ${blog.siteUrl ?? ""}`
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  const blogs = found
    .filter((blog) => FILTERS[status](blog))
    .toSorted(
      (a, b) =>
        Boolean(b.pinned) - Boolean(a.pinned) ||
        String(a.title).localeCompare(String(b.title)),
    );

  const last = Math.max(1, Math.ceil(blogs.length / PAGE_SIZE));
  const asked = /^\d+$/.test(query.page) ? Number(query.page) : 1;
  const page = Math.min(Math.max(asked, 1), last);

  return {
    blogs: blogs.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    categories: [...new Set(all.map((blog) => getCategory(blog)))].toSorted((a, b) =>
      a.localeCompare(b),
    ),
    filters: Object.keys(FILTERS)
      .map((name) => ({
        name,
        count: found.filter((blog) => FILTERS[name](blog)).length,
        current: name === status,
        href: getQuery({ status: name, category, q }),
      }))
      .filter(({ name, count, current }) => count > 0 || current || name === "all"),
    pages: getPages(page, last, { status, category, q }),
    status,
    category,
    q,
    total: all.length,
  };
}
