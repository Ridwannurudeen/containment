import { view } from "@forge/bridge";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { client } from "./bridge.ts";
import { theme } from "./theme.ts";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
void view.theme.enable().catch(() => {
  document.documentElement.dataset.colorMode = window.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches
    ? "dark"
    : "light";
});

let connecting = false;

function showConnectionProblem() {
  root.render(
    <main className="notebook" style={theme}>
      <h1>The Jira context could not be loaded</h1>
      <p role="alert">Reload this page in Jira to open the lab notebook.</p>
      <button
        type="button"
        aria-disabled={connecting}
        onClick={() => void openNotebook(true)}
      >
        Retry
      </button>
      <p className="status" role="status">
        {connecting && "Connecting to Jira…"}
      </p>
    </main>,
  );
}

async function openNotebook(retrying = false) {
  if (connecting) return;
  connecting = true;
  if (retrying) showConnectionProblem();
  else
    root.render(
      <main className="notebook" style={theme}>
        <h1>Containment</h1>
        <p className="status" role="status">
          Connecting to Jira…
        </p>
      </main>,
    );
  try {
    const context = await view.getContext();
    root.render(
      <App
        mode={context.moduleKey === "asfound-lab" ? "lab" : "panel"}
        client={client}
      />,
    );
  } catch {
    connecting = false;
    showConnectionProblem();
  }
}

void openNotebook();
