import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira, JiraError, type JiraTransport } from "../src/jira.ts";

function history(created: string, from: string, to: string, toString: string) {
  return {
    created,
    items: [
      {
        field: "status",
        fieldId: "status",
        from,
        fromString: `Status ${from}`,
        to,
        toString,
      },
    ],
  };
}

function jiraWith(
  handler: (path: string) => unknown,
  paths: string[],
): Jira {
  const transport: JiraTransport = async (path) => {
    paths.push(path);
    const value = handler(path);
    if (value instanceof Error) throw value;
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify(value),
    };
  };
  return new Jira(transport);
}

test("previousStatusChange omits the entry time when no transition matches the current status", async () => {
  const paths: string[] = [];
  const jira = jiraWith(
    () => ({
      fields: { status: { id: "3", name: "Done" } },
      changelog: {
        total: 1,
        histories: [history("2026-12-21T10:00:00.000Z", "1", "2", "Other")],
      },
    }),
    paths,
  );
  const entry = await jira.previousStatusChange("7");
  assert.deepEqual(entry, { from: "1" });
  assert.equal("at" in (entry ?? {}), false);
  assert.equal(paths.length, 1);
});

test("previousStatusChange returns the time of the matching current transition and not a newer other transition", async () => {
  const paths: string[] = [];
  const matching = "2026-12-21T10:00:00.000Z";
  const jira = jiraWith(
    () => ({
      fields: { status: { id: "42", name: "Done" } },
      changelog: {
        total: 2,
        histories: [
          history("2026-12-21T11:00:00.000Z", "9", "8", "Elsewhere"),
          history(matching, "41", "42", "Done"),
        ],
      },
    }),
    paths,
  );
  const entry = await jira.previousStatusChange("7");
  assert.deepEqual(entry, { from: "41", at: Date.parse(matching) });
  assert.equal(paths.length, 1);
});

test("previousStatusChange omits the entry time when the expanded histories are truncated", async () => {
  for (const total of [2, "2"]) {
    const paths: string[] = [];
    const matching = "2026-12-21T10:00:00.000Z";
    const jira = jiraWith(
      (path) => {
        if (path.includes("/changelog"))
          throw new Error(`unexpected changelog request ${path}`);
        return {
          fields: { status: { id: "42", name: "Done" } },
          changelog: {
            total,
            histories: [history(matching, "41", "42", "Done")],
          },
        };
      },
      paths,
    );
    const entry = await jira.previousStatusChange("7");
    assert.deepEqual(entry, { from: "41" });
    assert.equal("at" in (entry ?? {}), false);
    assert.equal(paths.length, 1);
  }
});

test("previousStatusChange rethrows an issue read error", async () => {
  const jira = jiraWith(() => new JiraError(500, "server error"), []);
  await assert.rejects(jira.previousStatusChange("7"), /server error/);
});
