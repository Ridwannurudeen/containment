import type { Message, Part } from "@a2a-js/sdk";
import { STATE_HEADERS_KEY, type ServerCallContext } from "@a2a-js/sdk/server";

/** A2UI v0.9 cards on INPUT_REQUIRED questions; see docs/r12-a2ui.md. */
export const A2UI_EXTENSION = "https://a2ui.org/a2a-extension/a2ui/v0.9";
const CATALOG = "com.atlassian.agentic-jira/v0_9/v1";
/** What Atlassian's starter sends; the a2ui.org spec writes the other. */
const MEDIA_TYPE = "application/json+a2ui";
const MEDIA_TYPES = [MEDIA_TYPE, "application/a2ui+json"];
const SELECTION = "/choice/selection";
const DECISIONS = "/tools/decisions";

export type Card =
  | {
      kind: "choice";
      surfaceId: string;
      label: string;
      /** value is the typed answer the option stands for. */
      options: { label: string; value: string }[];
    }
  | {
      kind: "approval";
      surfaceId: string;
      tool: { id: string; name: string; description: string };
    };

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Declared on this request only: the extensions header, or capabilities listing the Jira catalog. */
export function a2uiDeclared(
  message: Message,
  context: ServerCallContext,
): boolean {
  const capabilities = record(message.metadata?.a2uiClientCapabilities);
  if (capabilities) {
    const ids = record(capabilities["v0.9"])?.supportedCatalogIds;
    return Array.isArray(ids) && ids.includes(CATALOG);
  }
  const headers = record(context.state.get(STATE_HEADERS_KEY));
  const legacy = headers?.["x-a2a-extensions"];
  return [
    ...(context.requestedExtensions ?? []),
    ...message.extensions,
    ...(typeof legacy === "string" ? legacy.split(",") : []),
  ].some((uri) => uri.trim() === A2UI_EXTENSION);
}

export function isA2uiPart(part: Part): boolean {
  return [part.mediaType, part.metadata?.mimeType].some((type) =>
    MEDIA_TYPES.includes(type),
  );
}

function dataPart(value: object): Part {
  return {
    content: { $case: "data", value: { version: "v0.9", ...value } },
    mediaType: MEDIA_TYPE,
    filename: "",
    metadata: { mimeType: MEDIA_TYPE, extensionUri: A2UI_EXTENSION },
  };
}

/** One data part per A2UI message, as Jira expects: create, components, then data. */
export function cardParts(card: Card): Part[] {
  const { surfaceId } = card;
  const component =
    card.kind === "choice"
      ? {
          id: "root",
          component: "MultipleChoice",
          label: card.label,
          placeholder: "Choose one",
          options: card.options,
          value: { path: SELECTION },
          onChange: {
            event: {
              name: "choiceSelected",
              context: { selection: { path: SELECTION } },
            },
          },
        }
      : {
          id: "root",
          component: "ToolApproval",
          title: "Approve this step",
          tools: [card.tool],
          value: { path: DECISIONS },
          onSubmit: {
            event: {
              name: "toolsDecided",
              context: { decisions: { path: DECISIONS } },
            },
          },
        };
  return [
    dataPart({ createSurface: { surfaceId, catalogId: CATALOG } }),
    dataPart({ updateComponents: { surfaceId, components: [component] } }),
    ...(card.kind === "choice"
      ? [
          dataPart({
            updateDataModel: { surfaceId, path: SELECTION, value: [] },
          }),
        ]
      : []),
  ];
}

/** The typed answer a click on this card stands for; anything else answers nothing. */
export function cardAnswer(
  message: Message,
  card: Card | undefined,
): string | undefined {
  if (!card) return undefined;
  for (const part of message.parts) {
    // Matched on the unguessable surface id, not the part's media tag.
    if (part.content?.$case !== "data") continue;
    const value: unknown = part.content.value;
    for (const item of Array.isArray(value) ? value : [value]) {
      const action = record(record(item)?.action);
      if (action?.surfaceId !== card.surfaceId) continue;
      const context = record(action.context);
      if (card.kind === "choice" && action.name === "choiceSelected") {
        const selection = context?.selection;
        const chosen = Array.isArray(selection) ? selection : [selection];
        const option = card.options.find(
          (o) => chosen.length === 1 && o.value === chosen[0],
        );
        if (option) return option.value;
      }
      if (card.kind === "approval" && action.name === "toolsDecided") {
        const decision = record(context?.decisions)?.[card.tool.id];
        if (decision === "ALLOW") return "yes";
        if (decision === "REJECT") return "no";
      }
    }
  }
  return undefined;
}
