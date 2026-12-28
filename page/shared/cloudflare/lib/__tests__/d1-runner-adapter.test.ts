import { describe, expect, it, vi } from "vitest";
// Import the pure modules by subpath to avoid the package barrel, which
// pulls in DbTable → SmartTable (React + an unresolved `@/` alias under vitest).
import { isDestructiveSql, splitSqlStatements } from "@rightplace/db-table/src/lib/sql-statements";
import {
  createSqliteRunnerAdapter,
  type SqliteRunResult,
} from "@rightplace/db-table/src/adapters/sqlite-runner";

describe("splitSqlStatements", () => {
  it("splits on top-level semicolons", () => {
    expect(splitSqlStatements("SELECT 1; SELECT 2 ;SELECT 3")).toEqual([
      "SELECT 1",
      "SELECT 2",
      "SELECT 3",
    ]);
  });
  it("ignores semicolons inside string literals", () => {
    expect(splitSqlStatements("INSERT INTO t VALUES ('a;b'); SELECT 1")).toEqual([
      "INSERT INTO t VALUES ('a;b')",
      "SELECT 1",
    ]);
  });
  it("ignores semicolons in line and block comments", () => {
    expect(splitSqlStatements("SELECT 1 -- c;c\n; /* x;y */ SELECT 2")).toEqual([
      "SELECT 1 -- c;c",
      "/* x;y */ SELECT 2",
    ]);
  });
  it("returns a single statement when there is no semicolon", () => {
    expect(splitSqlStatements("SELECT * FROM t")).toEqual(["SELECT * FROM t"]);
  });
});

describe("isDestructiveSql", () => {
  it("flags DELETE/DROP/TRUNCATE/ALTER/UPDATE", () => {
    expect(isDestructiveSql("DELETE FROM t")).toBe(true);
    expect(isDestructiveSql("drop table t")).toBe(true);
    expect(isDestructiveSql("UPDATE t SET a=1")).toBe(true);
    expect(isDestructiveSql("ALTER TABLE t ADD COLUMN c TEXT")).toBe(true);
  });
  it("does not flag SELECT / INSERT", () => {
    expect(isDestructiveSql("SELECT * FROM t")).toBe(false);
    expect(isDestructiveSql("INSERT INTO t VALUES (1)")).toBe(false);
  });
  it("flags one behind comments or common tables", () => {
    expect(isDestructiveSql("-- tidy up\n/* all */ DELETE FROM t")).toBe(true);
    expect(isDestructiveSql("WITH old AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM old)")).toBe(true);
    expect(isDestructiveSql("-- delete nothing\nSELECT 1")).toBe(false);
    expect(isDestructiveSql("WITH a AS (SELECT 1) SELECT * FROM a")).toBe(false);
  });
  it("flags a destructive statement anywhere in a multi-statement string", () => {
    expect(isDestructiveSql("SELECT 1; DROP TABLE t")).toBe(true);
  });
});

/** Fake runner: answers by SQL prefix, records every statement. */
function fakeRunner(answer: (sql: string) => SqliteRunResult) {
  const sqls: string[] = [];
  const runSql = vi.fn(async (sql: string) => {
    sqls.push(sql);
    return answer(sql);
  });
  const adapter = createSqliteRunnerAdapter({ displayName: "D1: test", engine: "d1", runSql });
  return { adapter, sqls };
}

const rowsResult = (rows: Record<string, unknown>[]): SqliteRunResult => ({
  columns: rows[0] ? Object.keys(rows[0]) : [],
  rows: rows as never,
  rowsAffected: 0,
});

describe("createSqliteRunnerAdapter", () => {
  it("listTables parses sqlite_master", async () => {
    const { adapter } = fakeRunner(() =>
      rowsResult([
        { name: "users", type: "table" },
        { name: "v_active", type: "view" },
      ]),
    );
    const tables = await adapter.listTables();
    expect(tables).toEqual([
      { name: "users", type: "table" },
      { name: "v_active", type: "view" },
    ]);
  });

  it("fetchRows builds SELECT + COUNT and returns totalCount", async () => {
    const { adapter, sqls } = fakeRunner((sql) =>
      sql.includes("COUNT(*)") ? rowsResult([{ c: 42 }]) : rowsResult([{ id: 1 }, { id: 2 }]),
    );
    const res = await adapter.fetchRows({ table: "users", offset: 20, limit: 10 });
    expect(res.totalCount).toBe(42);
    expect(res.rows).toHaveLength(2);
    expect(sqls[0]).toContain('SELECT * FROM "users"');
    expect(sqls[0]).toContain("LIMIT 10 OFFSET 20");
    expect(sqls[1]).toContain('SELECT COUNT(*) AS c FROM "users"');
  });

  it("updateCell issues a parameter-free UPDATE with WHERE pk", async () => {
    const { adapter, sqls } = fakeRunner(() => rowsResult([]));
    await adapter.updateCell({ table: "users", primaryKey: { id: 5 }, column: "name", value: "Ann" });
    expect(sqls[0]).toBe(`UPDATE "users" SET "name" = 'Ann' WHERE "id" = 5`);
  });

  it("executeQuery passes SQL through and returns columns/rows", async () => {
    const { adapter, sqls } = fakeRunner(() => rowsResult([{ n: 1 }]));
    const out = await adapter.executeQuery("SELECT 1 AS n");
    expect(sqls[0]).toBe("SELECT 1 AS n");
    expect(out.columns).toEqual(["n"]);
    expect(out.rows).toEqual([{ n: 1 }]);
  });

  it("truncateTable uses DELETE (SQLite has no TRUNCATE)", async () => {
    const { adapter, sqls } = fakeRunner(() => rowsResult([]));
    await adapter.truncateTable("logs");
    expect(sqls[0]).toBe(`DELETE FROM "logs"`);
  });
});
