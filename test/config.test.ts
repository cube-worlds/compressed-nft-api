import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config.js";

const GOOD = {
  MONGO_URI: "mongodb://localhost:27017",
  MONGO_DB: "cnft_test",
  PORT: "8080",
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: "hunter2",
  DEPTH: "10",
  DATA_DIR: "/tmp/cnft",
  TONCENTER_URI: "https://toncenter.com/api/v2/jsonRPC",
};

describe("loadConfig", () => {
  it("returns a fully-typed Config on the happy path", () => {
    const c = loadConfig(GOOD);
    expect(c.mongoUri).toBe("mongodb://localhost:27017");
    expect(c.mongoDb).toBe("cnft_test");
    expect(c.port).toBe(8080);
    expect(c.adminUsername).toBe("admin");
    expect(c.adminPassword).toBe("hunter2");
    expect(c.depth).toBe(10);
    expect(c.dataDir).toBe("/tmp/cnft");
    expect(c.toncenterUri).toBe("https://toncenter.com/api/v2/jsonRPC");
  });

  it("defaults MONGO_DB to 'cnft' when absent", () => {
    const { MONGO_DB, ...rest } = GOOD;
    void MONGO_DB;
    const c = loadConfig(rest);
    expect(c.mongoDb).toBe("cnft");
  });

  it("throws when a required variable is missing", () => {
    const { MONGO_URI, ...rest } = GOOD;
    void MONGO_URI;
    expect(() => loadConfig(rest)).toThrow(/MONGO_URI/);
  });

  it("rejects out-of-range DEPTH", () => {
    expect(() => loadConfig({ ...GOOD, DEPTH: "0" })).toThrow(/DEPTH/);
    expect(() => loadConfig({ ...GOOD, DEPTH: "31" })).toThrow(/DEPTH/);
  });

  it("rejects a non-URL TONCENTER_URI", () => {
    expect(() => loadConfig({ ...GOOD, TONCENTER_URI: "not-a-url" })).toThrow(
      /TONCENTER_URI/,
    );
  });

  it("rejects a non-numeric PORT", () => {
    expect(() => loadConfig({ ...GOOD, PORT: "eighty" })).toThrow(/PORT/);
  });
});
