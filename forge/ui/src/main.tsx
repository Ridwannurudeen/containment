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
void view
  .getContext()
  .then((context) => {
    root.render(
      <App
        mode={context.moduleKey === "asfound-lab" ? "lab" : "panel"}
        client={client}
      />,
    );
  })
  .catch(() => {
    root.render(
      <main className="notebook" style={theme}>
        <h1>The Jira context could not be loaded</h1>
        <p role="alert">Reload this page in Jira to open the lab notebook.</p>
      </main>,
    );
  });
