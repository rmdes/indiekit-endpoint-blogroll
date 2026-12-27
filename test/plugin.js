import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import BlogrollEndpoint from "../index.js";

describe("background sync", () => {
  it("starts when the database connects after init, and stops on destroy", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    // Indiekit 1.0.0-beta.33: no application.mongodbUrl, database opened after init
    const Indiekit = {
      addEndpoint() {},
      addCollection() {},
      config: { application: {} },
      database: false,
    };
    const collection = mock.fn(() => {
      throw new Error("reached the database");
    });
    const plugin = new BlogrollEndpoint();
    plugin.init(Indiekit);
    Indiekit.database = { collection };

    t.mock.timers.tick(15_000);
    assert.ok(collection.mock.callCount() > 0);

    plugin.destroy();
    const calls = collection.mock.callCount();
    t.mock.timers.tick(7_200_000);
    assert.equal(collection.mock.callCount(), calls);
  });

  it("stops before the first sync", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const collection = mock.fn();
    const plugin = new BlogrollEndpoint();
    plugin.init({
      addEndpoint() {},
      addCollection() {},
      config: { application: {} },
      database: { collection },
    });
    plugin.destroy();
    t.mock.timers.tick(7_200_000);
    assert.equal(collection.mock.callCount(), 0);
  });
});
