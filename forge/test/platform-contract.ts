import { ForgeSQLAPIError } from "@forge/sql";

export type LimitStatus = "live-observed" | "sourced" | "unverified";

export interface LimitEntry {
  readonly status: LimitStatus;
  readonly value: string | number | boolean | readonly string[];
  readonly source: string;
}

/**
 * Platform limits enforced by the test fakes. A limit is encoded only when it
 * has a live observation or an in-repo source. Anything else is listed here as
 * unverified with its call sites so it stays visible to the owner.
 */
export const PLATFORM_LIMITS = {
  jiraSearchProperties: {
    status: "live-observed",
    value: 5,
    source:
      "Jira search/jql accepted at most 5 issue properties live (LIVEFIX-sample-create.md); forge/src/jira.ts:822-823; 49bbf3f:forge/test/setup-world.ts:715-717",
  },
  forgeSqlBoundLimit: {
    status: "live-observed",
    value: false,
    source:
      "Production Forge SQL rejected a bound LIMIT parameter (commit de278ac); 49bbf3f:forge/test/case-review-fixture.ts:57-65; forge/src/database.ts:1121-1122,1391-1392,1853-1854,2282",
  },
  rovoActionExtraKeys: {
    status: "live-observed",
    value: ["orgId", "context"],
    source:
      "Live Rovo action payloads carry orgId and context beside the declared inputs (forge/src/mcp.ts:41-42; forge/test/agent-xexam.test.ts:2254-2261)",
  },
  routerProjectKey: {
    status: "live-observed",
    value: true,
    source:
      "router.navigate to the Lab project page needs projectKey (commit e8271bc; forge/ui/src/bridge.ts:82-92; forge/ui/test/bridge.test.ts:312-314)",
  },
  jiraPropertyValueBytes: {
    status: "sourced",
    value: 32768,
    source:
      "Jira entity property limit of 32768 bytes: forge/src/evidence-handoff.ts:14-15; forge/src/jira.ts:874,1214,1227; docs/r8-d.md:484",
  },
  jiraCommentChars: {
    status: "sourced",
    value: 32767,
    source:
      "Jira comment limit of 32767 characters: forge/src/evidence-comment.ts:47; docs/r-report.md:863,885,900",
  },
  jiraDescriptionChars: {
    status: "unverified",
    value: 32767,
    source:
      "No in-repo Jira source; the app bounds notice text itself at forge/src/containment.ts:914-965. Call sites: forge/src/jira.ts (notice create)",
  },
  jiraSearchPagination: {
    status: "sourced",
    value: "nextPageToken",
    source:
      "Search pages carry isLast and nextPageToken, and the app echoes the token: forge/src/jira.ts:816-851; docs/w10-second-run.md:29; docs/w8-jira-shapes.md:129",
  },
  resolverInvocationMs: {
    status: "sourced",
    value: 25000,
    source: "Forge ordinary function limit of 25 s: research/01-ground-truth.md:42,829",
  },
  rovoActionInvocationMs: {
    status: "sourced",
    value: 55000,
    source: "Forge Rovo action limit of 55 s: research/01-ground-truth.md:42,829",
  },
  resolverRequestBytes: {
    status: "sourced",
    value: 500000,
    source:
      "UI request payload limit of 500 KB: research/01-ground-truth.md:830,891,908",
  },
  resolverResponseBytes: {
    status: "sourced",
    value: 5000000,
    source: "Frontend response limit of 5 MB: research/01-ground-truth.md:830,908",
  },
  rovoActionResponseBytes: {
    status: "sourced",
    value: 4500000,
    source:
      "App tool reply limit of 4.5 MB below the documented 5 MB action limit: forge/src/mcp.ts:50; docs/data-flows.md:21; research/01-ground-truth.md:553",
  },
  jiraSearchMaxResults: {
    status: "unverified",
    value: "unknown",
    source:
      "No in-repo source for the server cap. Call sites: forge/src/jira.ts:553,656,795,831,1183,1344,1496,1520; forge/src/workflow.ts:484",
  },
  jiraLabelLength: {
    status: "unverified",
    value: "unknown",
    source:
      "No in-repo source for the server label length cap. Call sites: forge/src/jira.ts:887,913,943,990,1137,1158-1159,1168,1388,1449-1453; forge/src/case-import.ts:1739,1829; forge/src/containment.ts:2031",
  },
  jiraIssueGetProperties: {
    status: "unverified",
    value: "unknown",
    source:
      "No in-repo source for the single-issue GET properties cap. Call sites: forge/src/jira.ts:696 (nine properties), forge/src/jira.ts:1618 (variable list)",
  },
  jiraPagingCaps: {
    status: "unverified",
    value: "unknown",
    source:
      "No in-repo source for the server page size caps. Call sites: comments maxResults=100 at forge/src/jira.ts:1496,1520 and maxResults=10 or 11 at forge/src/jira.ts:1344; project/search maxResults=50 at forge/src/jira.ts:553; createmeta maxResults=50 at forge/src/jira.ts:656",
  },
} as const satisfies Record<string, LimitEntry>;

export type LimitKey = keyof typeof PLATFORM_LIMITS;

export interface ContractViolation {
  readonly limit: LimitKey;
  readonly status: number;
  readonly message: string;
}

const JIRA_SEARCH_PROPERTIES_MAX = PLATFORM_LIMITS.jiraSearchProperties.value;
const JIRA_PROPERTY_BYTES_MAX = PLATFORM_LIMITS.jiraPropertyValueBytes.value;
const JIRA_COMMENT_CHARS_MAX = PLATFORM_LIMITS.jiraCommentChars.value;
const JIRA_DESCRIPTION_CHARS_MAX = PLATFORM_LIMITS.jiraDescriptionChars.value;
const RESOLVER_REQUEST_BYTES_MAX = PLATFORM_LIMITS.resolverRequestBytes.value;
const RESOLVER_RESPONSE_BYTES_MAX = PLATFORM_LIMITS.resolverResponseBytes.value;
const RESOLVER_MS_MAX = PLATFORM_LIMITS.resolverInvocationMs.value;
const ROVO_RESPONSE_BYTES_MAX = PLATFORM_LIMITS.rovoActionResponseBytes.value;
const ROVO_MS_MAX = PLATFORM_LIMITS.rovoActionInvocationMs.value;
const PAGE_TOKEN_PREFIX = "asfound-page-";

export function encodedBytes(value: unknown): number {
  const encoded = JSON.stringify(value ?? null) ?? "undefined";
  return Buffer.byteLength(encoded, "utf8");
}

function propertyByteLength(value: unknown): number {
  return encodedBytes(value);
}

function commentLength(body: unknown): number {
  const record = body && typeof body === "object"
    ? body as { body?: unknown }
    : undefined;
  return JSON.stringify(record && "body" in record ? record.body : body ?? "").length;
}

function boundSqlKeyword(statement: string): "LIMIT" | "OFFSET" | undefined {
  if (/\bLIMIT\s+(?:\?|\d+\s*,\s*\?)/i.test(statement)) return "LIMIT";
  if (/\bOFFSET\s+\?/i.test(statement)) return "OFFSET";
  return undefined;
}

export function forgeSqlViolation(statement: string): ContractViolation | undefined {
  const keyword = boundSqlKeyword(statement);
  if (!keyword) return undefined;
  return {
    limit: "forgeSqlBoundLimit",
    status: 400,
    message: `Incorrect arguments to ${keyword}`,
  };
}

export function forgeSqlBoundError(keyword: "LIMIT" | "OFFSET"): ForgeSQLAPIError {
  return new ForgeSQLAPIError(
    { status: 400, statusText: "Bad Request" },
    {
      code: "SQL_EXECUTION_ERROR",
      message: `Incorrect arguments to ${keyword}`,
      context: {
        debug: { code: "ER_WRONG_ARGUMENTS", errno: 1210, sqlState: "HY000" },
      },
    },
  );
}

/**
 * Validates one Jira request against the shape limits Jira enforces. Returns
 * the refusal a strict fake must send, or undefined when the request is valid.
 */
export function jiraViolation(
  method: string,
  path: string,
  body: unknown,
): ContractViolation | undefined {
  const upper = method.toUpperCase();
  const base = path.split("?")[0];
  if (upper === "POST" && base === "/rest/api/3/search/jql") {
    const input = body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : {};
    const properties = Array.isArray(input.properties) ? input.properties : [];
    if (properties.length > JIRA_SEARCH_PROPERTIES_MAX) {
      return {
        limit: "jiraSearchProperties",
        status: 400,
        message: "A search can include at most 5 issue properties.",
      };
    }
    const token = input.nextPageToken;
    if (
      token !== undefined &&
      (typeof token !== "string" || !/^asfound-page-\d+$/.test(token))
    ) {
      return {
        limit: "jiraSearchPagination",
        status: 400,
        message: "Invalid nextPageToken.",
      };
    }
    return undefined;
  }
  if (
    upper === "PUT" &&
    /^\/rest\/api\/3\/issue\/[^/]+\/properties\/[^/]+$/.test(base)
  ) {
    if (propertyByteLength(body) > JIRA_PROPERTY_BYTES_MAX) {
      return {
        limit: "jiraPropertyValueBytes",
        status: 400,
        message: "The property value exceeds Jira's 32768-byte limit.",
      };
    }
    return undefined;
  }
  if (
    (upper === "POST" || upper === "PUT") &&
    /^\/rest\/api\/3\/issue(?:\/\d+)?$/.test(base)
  ) {
    const input = body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : {};
    const properties = Array.isArray(input.properties) ? input.properties : [];
    for (const entry of properties) {
      if (!entry || typeof entry !== "object") continue;
      const value = (entry as { value?: unknown }).value;
      if (propertyByteLength(value) > JIRA_PROPERTY_BYTES_MAX) {
        return {
          limit: "jiraPropertyValueBytes",
          status: 400,
          message: "The property value exceeds Jira's 32768-byte limit.",
        };
      }
    }
    const fields = input.fields && typeof input.fields === "object" && !Array.isArray(input.fields)
      ? input.fields as Record<string, unknown>
      : undefined;
    if (
      fields &&
      fields.description !== undefined &&
      JSON.stringify(fields.description).length > JIRA_DESCRIPTION_CHARS_MAX
    ) {
      return {
        limit: "jiraDescriptionChars",
        status: 400,
        message: "The description exceeds Jira's 32,767-character limit.",
      };
    }
    return undefined;
  }
  if (
    (upper === "POST" || upper === "PUT") &&
    /^\/rest\/api\/3\/issue\/[^/]+\/comment(?:\/\d+)?$/.test(base)
  ) {
    if (commentLength(body) > JIRA_COMMENT_CHARS_MAX) {
      return {
        limit: "jiraCommentChars",
        status: 400,
        message: "The comment body exceeds Jira's 32,767-character limit.",
      };
    }
    return undefined;
  }
  return undefined;
}

export interface JiraSearchPage<T> {
  readonly items: T[];
  readonly isLast: boolean;
  readonly nextPageToken?: string;
}

/** Applies Jira's nextPageToken paging shape to a fake search result list. */
export function jiraSearchPage<T>(items: readonly T[], body: unknown): JiraSearchPage<T> {
  const input = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};
  const requested = typeof input.maxResults === "number" &&
      Number.isFinite(input.maxResults) && input.maxResults > 0
    ? Math.floor(input.maxResults)
    : 50;
  const token = typeof input.nextPageToken === "string" ? input.nextPageToken : undefined;
  const offset = token === undefined ? 0 : Number(token.slice(PAGE_TOKEN_PREFIX.length));
  const start = Number.isFinite(offset) && offset >= 0 ? offset : 0;
  const page = items.slice(start, start + requested);
  const end = start + page.length;
  const isLast = end >= items.length;
  return isLast
    ? { items: page, isLast: true }
    : { items: page, isLast: false, nextPageToken: `${PAGE_TOKEN_PREFIX}${end}` };
}

/** The extra keys the live Rovo runtime adds beside every action's inputs. */
export function rovoPayload(input: Record<string, unknown>): Record<string, unknown> {
  return {
    ...input,
    orgId: "11111111-2222-3333-4444-555555555555",
    context: {
      cloudId: "fictional-rovo",
      moduleKey: "containment-action",
      jira: { issueKey: "OPS-1" },
    },
  };
}

/** Rejects a router navigation that omits the key for a project page. */
export function assertProjectPageNavigation(target: unknown): void {
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    throw new Error("router.navigate requires a navigation target.");
  }
  const value = target as { target?: unknown; projectKey?: unknown };
  if (value.target !== "module") return;
  if (typeof value.projectKey !== "string" || !value.projectKey.trim()) {
    throw new Error("router.navigate requires projectKey for project-page navigation.");
  }
}

export function contractRouter<T extends Record<string, unknown>>(router: T): T {
  const navigate = router.navigate;
  if (typeof navigate !== "function") return router;
  const wrapped = (target: unknown) => {
    assertProjectPageNavigation(target);
    return (navigate as (value: unknown) => unknown)(target);
  };
  return { ...router, navigate: wrapped };
}

/**
 * Records every fake call and the largest value that crossed each platform
 * budget, so a test can assert that a path stayed inside the contract.
 */
export class ContractRecorder {
  readonly violations: ContractViolation[] = [];
  jiraCalls = 0;
  sqlCalls = 0;
  resolverCalls = 0;
  actionCalls = 0;
  maxSearchProperties = 0;
  maxPropertyBytes = 0;
  maxCommentChars = 0;
  maxResolverRequestBytes = 0;
  maxResolverResponseBytes = 0;
  maxResolverMs = 0;
  maxActionRequestBytes = 0;
  maxActionResponseBytes = 0;
  maxActionMs = 0;

  jira(method: string, path: string, body: unknown): ContractViolation | undefined {
    this.jiraCalls++;
    const base = path.split("?")[0];
    const input = body && typeof body === "object" && !Array.isArray(body)
      ? body as Record<string, unknown>
      : {};
    if (method.toUpperCase() === "POST" && base === "/rest/api/3/search/jql") {
      const properties = Array.isArray(input.properties) ? input.properties : [];
      this.maxSearchProperties = Math.max(this.maxSearchProperties, properties.length);
    }
    if (method.toUpperCase() === "PUT" && /\/properties\/[^/]+$/.test(base)) {
      this.maxPropertyBytes = Math.max(this.maxPropertyBytes, propertyByteLength(body));
    }
    if (
      (method.toUpperCase() === "POST" || method.toUpperCase() === "PUT") &&
      /\/comment(?:\/\d+)?$/.test(base)
    ) {
      this.maxCommentChars = Math.max(this.maxCommentChars, commentLength(body));
    }
    const violation = jiraViolation(method, path, body);
    if (violation) this.violations.push(violation);
    return violation;
  }

  sql(statement: string): ContractViolation | undefined {
    this.sqlCalls++;
    const violation = forgeSqlViolation(statement);
    if (violation) this.violations.push(violation);
    return violation;
  }

  resolver(payload: unknown, reply: unknown, elapsedMs: number): void {
    this.resolverCalls++;
    const requestBytes = encodedBytes(payload);
    const responseBytes = encodedBytes(reply);
    this.maxResolverRequestBytes = Math.max(this.maxResolverRequestBytes, requestBytes);
    this.maxResolverResponseBytes = Math.max(this.maxResolverResponseBytes, responseBytes);
    this.maxResolverMs = Math.max(this.maxResolverMs, elapsedMs);
    if (requestBytes > RESOLVER_REQUEST_BYTES_MAX) {
      this.violations.push({
        limit: "resolverRequestBytes",
        status: 413,
        message: "Resolver payload exceeds the 500 KB UI request limit.",
      });
    }
    if (responseBytes > RESOLVER_RESPONSE_BYTES_MAX) {
      this.violations.push({
        limit: "resolverResponseBytes",
        status: 413,
        message: "Resolver reply exceeds the 5 MB frontend response limit.",
      });
    }
    if (elapsedMs > RESOLVER_MS_MAX) {
      this.violations.push({
        limit: "resolverInvocationMs",
        status: 504,
        message: "Resolver exceeded the 25 s invocation limit.",
      });
    }
  }

  action(payload: unknown, reply: unknown, elapsedMs: number): void {
    this.actionCalls++;
    const requestBytes = encodedBytes(payload);
    const responseBytes = encodedBytes(reply);
    this.maxActionRequestBytes = Math.max(this.maxActionRequestBytes, requestBytes);
    this.maxActionResponseBytes = Math.max(this.maxActionResponseBytes, responseBytes);
    this.maxActionMs = Math.max(this.maxActionMs, elapsedMs);
    if (responseBytes > ROVO_RESPONSE_BYTES_MAX) {
      this.violations.push({
        limit: "rovoActionResponseBytes",
        status: 413,
        message: "Action reply exceeds the 4.5 MB tool response limit.",
      });
    }
    if (elapsedMs > ROVO_MS_MAX) {
      this.violations.push({
        limit: "rovoActionInvocationMs",
        status: 504,
        message: "Action exceeded the 55 s invocation limit.",
      });
    }
  }
}

export function assertContractClean(recorder: ContractRecorder): void {
  if (recorder.violations.length > 0) {
    const summary = recorder.violations
      .map((entry) => `${entry.limit}: ${entry.message}`)
      .join("; ");
    throw new Error(`Platform contract violations: ${summary}`);
  }
}
