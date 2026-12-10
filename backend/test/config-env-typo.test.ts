import "./env.js";
import "./config-env-typo-env.js"; // after env.js, which sets valid values
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { config } from "../src/config.js";

describe("numeric env typos fall back to the default", () => {
  it("keeps the defaults when the value is not a non-negative integer", () => {
    assert.equal(config.customerCodesReservedForCustomers, 150);
    assert.equal(config.humanCheckMaxNumber, 100_000);
  });
});
