# Blogroll Endpoint for Indiekit

An Indiekit plugin that provides a comprehensive blogroll management system with feed aggregation, admin UI, and public API.

The plug-in collects and publishes. It does not add a page to your website: your theme does that, whatever it is built with. See [Show it on your website](#show-it-on-your-website).

The list and its feed addresses are public. Hide private feeds, such as a paid subscription with a personal address.

## Features

- **Multiple Source Types:** Import blogs from OPML files/URLs, Microsub subscriptions, or add manually
- **Background Feed Fetching:** Automatically syncs blogs and caches recent items
- **Microsub Integration:** Mirror your Microsub subscriptions as a blogroll (zero duplication)
- **Admin UI:** Manage sources, blogs, and view recent activity
- **Open Data:** Latest posts as JSON Feed and your blogs as OPML, for a website made with any tool
- **Public JSON API:** Read-only endpoints for frontend integration
- **Feed Discovery:** Auto-discover feeds from website URLs
- **Item Retention:** Automatic cleanup of old items (encourages fresh content discovery)

## Installation

```bash
npm install @rmdes/indiekit-endpoint-blogroll
```

## Configuration

Add to your `indiekit.config.js`:

```javascript
export default {
  plugins: ["@rmdes/indiekit-endpoint-blogroll"],
  "@rmdes/indiekit-endpoint-blogroll": {
    maxItemAge: 14,
  },
};
```

| Option | Type | Description |
| :--- | :--- | :--- |
| `mountPath` | `string` | Path to the plug-in. _Optional_, defaults to `/blogrollapi`. |
| `syncInterval` | `number` | Milliseconds between updates. _Optional_, defaults to `3600000` (1 hour). |
| `maxItemsPerBlog` | `number` | How many posts to read from each feed. _Optional_, defaults to `50`. |
| `maxItemAge` | `number` | Days to keep a post. _Optional_, defaults to `30`. |
| `fetchTimeout` | `number` | Milliseconds to wait for a feed to answer. _Optional_, defaults to `15000`. |

## Requirements

- **Indiekit:** `>=1.0.0-beta.25`
- **Database:** any [database adapter](https://getindiekit.com/api/add-collection) Indiekit offers
- **Optional:** `@rmdes/indiekit-endpoint-microsub` for Microsub integration

## Usage

### Admin UI

Navigate to `/blogrollapi` in your Indiekit instance to access:

- **Dashboard:** View sync status, blog counts, recent activity
- **Sources:** Manage OPML and Microsub sources
- **Blogs:** Find any blog by name, address, category or status, see why its last check failed, and add, edit, refresh or delete it
- **Manual Sync:** Trigger immediate sync or clear and resync. It says how many blogs could not be read; a sync that takes longer than 20 seconds goes on in the background

### Source Types

1. **OPML URL:** Point to a public OPML file (e.g., your feed reader's export)
2. **OPML File:** Paste OPML XML directly into the form
3. **Microsub:** Import subscriptions from your Microsub channels
4. **Manual:** Add individual blog feeds one at a time

A blog that several sources have is listed once. The first source that brought it keeps it up to date, and a blog you added yourself stays as it is. In an OPML file with folders inside folders, the innermost folder is the category. Deleting a source deletes the blogs it brought.

## Data

| Address | Format |
| :--- | :--- |
| `/blogrollapi/feed.json` | Latest posts as [JSON Feed](https://jsonfeed.org). The blog is the author. `?limit=` sets how many, 50 by default and at most 200. |
| `/blogrollapi/subscriptions.opml` | The blogs by category, as [OPML](https://opml.org). |

`feed.json` has a summary of each post as `content_text`, not the whole post. It is plain text, as are titles and names: escape them, as the examples below do.

## Show it on your website

Read `feed.json` when your site builds, and rebuild it on a schedule: a new post on a blog you follow does not trigger a build the way your own do. Replace `https://indiekit.example` with the address of your Indiekit server.

### Eleventy

`_data/blogroll.js`:

```js
export default async function () {
  const response = await fetch("https://indiekit.example/blogrollapi/feed.json");
  if (!response.ok) throw new Error(`Blogroll: ${response.status}`);
  return response.json();
}
```

`blogroll.njk`, in your content directory:

```njk
---
title: Blogroll
permalink: /blogroll/
---
<ul>
{% for post in blogroll.items %}
  <li>
    <a href="{{ post.url }}">{{ post.title }}</a>, {{ post.authors[0].name }}
    <p>{{ post.content_text }}</p>
  </li>
{% endfor %}
</ul>
```

### Hugo

`content/blogroll.md`:

```md
---
title: Blogroll
layout: blogroll
---
```

`layouts/_default/blogroll.html`:

```go-html-template
{{ define "main" }}
{{ $url := "https://indiekit.example/blogrollapi/feed.json" }}
{{ with try (resources.GetRemote $url) }}
  {{ with .Err }}
    {{ errorf "Blogroll: %s" . }}
  {{ else with .Value }}
    {{ $feed := . | transform.Unmarshal (dict "format" "json") }}
    <ul>
    {{ range $feed.items }}
      <li>
        <a href="{{ .url }}">{{ .title }}</a>, {{ (index .authors 0).name }}
        <p>{{ .content_text }}</p>
      </li>
    {{ end }}
    </ul>
  {{ else }}
    {{ errorf "Blogroll: nothing at %s" $url }}
  {{ end }}
{{ end }}
{{ end }}
```

Hugo keeps what it downloads: build with `--ignoreCache`, or set `maxAge` for `getresource` under [caches](https://gohugo.io/configuration/caches/).

Hugo does not read from `localhost` or a private address by default. To try this with Indiekit on your own machine, allow its address:

```sh
HUGO_SECURITY_HTTP_URLS='^http://localhost:3000/' hugo --ignoreCache
```

### Jekyll

Jekyll cannot read an address itself. Download the file before each build:

```sh
curl -fsS https://indiekit.example/blogrollapi/feed.json -o _data/blogroll.json
```

`blogroll.html`:

```liquid
---
title: Blogroll
permalink: /blogroll/
---
<ul>
{% for post in site.data.blogroll.items %}
  <li>
    <a href="{{ post.url }}">{{ post.title | escape }}</a>, {{ post.authors[0].name | escape }}
    <p>{{ post.content_text | escape }}</p>
  </li>
{% endfor %}
</ul>
```

## JSON API

An earlier, plug-in specific API, kept for themes that use it.

All API endpoints return JSON (except OPML export which returns XML).

**List Blogs**
```
GET /blogrollapi/api/blogs?category=Tech&limit=100&offset=0
```

**Get Blog with Recent Items**
```
GET /blogrollapi/api/blogs/:id
```

**List Items Across All Blogs**
```
GET /blogrollapi/api/items?blog=<id>&category=Tech&limit=50&offset=0
```

**List Categories**
```
GET /blogrollapi/api/categories
```

**Sync Status**
```
GET /blogrollapi/api/status
```

**Export OPML**
```
GET /blogrollapi/api/opml                  (all blogs)
GET /blogrollapi/api/opml/:category        (specific category)
```

### Example Response

**GET /blogrollapi/api/blogs**
```json
{
  "items": [
    {
      "id": "507f1f77bcf86cd799439011",
      "title": "Example Blog",
      "description": "A great blog about tech",
      "feedUrl": "https://example.com/feed",
      "siteUrl": "https://example.com",
      "feedType": "rss",
      "category": "Tech",
      "tags": ["programming", "web"],
      "photo": "https://example.com/icon.png",
      "status": "active",
      "itemCount": 25,
      "pinned": false,
      "lastFetchAt": "2026-02-13T10:30:00.000Z"
    }
  ],
  "total": 42,
  "hasMore": true
}
```

**GET /blogrollapi/api/items**
```json
{
  "items": [
    {
      "id": "507f1f77bcf86cd799439011",
      "url": "https://example.com/post/hello",
      "title": "Hello World",
      "summary": "My first blog post...",
      "published": "2026-02-13T10:00:00.000Z",
      "isFuture": false,
      "author": { "name": "Jane Doe" },
      "photo": ["https://example.com/image.jpg"],
      "categories": ["announcement"],
      "blog": {
        "id": "507f1f77bcf86cd799439011",
        "title": "Example Blog",
        "siteUrl": "https://example.com",
        "category": "Tech",
        "photo": "https://example.com/icon.png"
      }
    }
  ],
  "hasMore": false
}
```

## Microsub Integration

If you have `@rmdes/indiekit-endpoint-microsub` installed, the blogroll can mirror your subscriptions:

1. Create a Microsub source in the admin UI
2. Select specific channels or sync all channels
3. Add a category prefix (optional) to distinguish Microsub blogs
4. Blogs and items are referenced, not duplicated

**Benefits:**
- Zero data duplication - items are served directly from Microsub
- Automatic orphan cleanup when feeds are unsubscribed
- Webhook support for real-time updates

## Background Sync

The plugin automatically syncs in the background:

1. **Initial Sync:** Runs 15 seconds after server startup
2. **Periodic Sync:** Runs every `syncInterval` milliseconds (default 1 hour)
3. **What it Does:**
   - Syncs enabled sources (OPML/Microsub)
   - Fetches new items from active blogs
   - Deletes items older than `maxItemAge` days
   - Updates sync statistics

**Manual Sync:**
- Trigger from the dashboard
- Use `POST /blogrollapi/sync` (protected endpoint)
- Use `POST /blogrollapi/clear-resync` to clear and resync all

## Feed Discovery

The plugin includes auto-discovery for finding feeds from website URLs:

```javascript
// In the admin UI, when adding a blog, paste a website URL
// The plugin will:
// 1. Check <link rel="alternate"> tags in HTML
// 2. Try common feed paths (/feed, /rss, /atom.xml, etc.)
// 3. Suggest discovered feeds
```

## Item Retention

Posts older than `maxItemAge` days are deleted at each sync, and not fetched again. A blog that has published nothing in that time stays in the list, without posts. Set a larger `maxItemAge` to show quieter blogs.

## Blog Status

- **active:** Blog is working, fetching items normally
- **error:** Last fetch failed (see `lastError` for details)
- **deleted:** Soft-deleted, won't be recreated by sync

## Navigation

The plugin adds itself to Indiekit's navigation:

- **Menu Item:** "Blogroll" (requires database)
- **Shortcut:** Bookmark icon in admin dashboard

## Security

- **Protected Routes:** Admin UI and management endpoints require authentication
- **Public Routes:** Read-only API endpoints are publicly accessible
- **XSS Prevention:** Feed content is sanitized with `sanitize-html`
- **Feed Discovery:** Protected to prevent abuse (requires authentication)

## Supported Feed Formats

- RSS 2.0
- Atom 1.0
- JSON Feed 1.0

## Contributing

Report issues at: https://github.com/rmdes/indiekit-endpoint-blogroll/issues

## License

MIT
