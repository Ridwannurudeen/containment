import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { view } from "@forge/bridge";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { client } from "./bridge.js";
import { theme } from "./theme.js";
import "./styles.css";
const root = createRoot(document.getElementById("root"));
void view.theme.enable().catch(() => {
    document.documentElement.dataset.colorMode = window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
});
let connecting = false;
function showConnectionProblem() {
    root.render(_jsxs("main", { className: "notebook", style: theme, children: [_jsx("h1", { children: "The Jira context could not be loaded" }), _jsx("p", { role: "alert", children: "Reload this page in Jira to open the lab notebook." }), _jsx("button", { type: "button", "aria-disabled": connecting, onClick: () => void openNotebook(true), children: "Retry" }), _jsx("p", { className: "status", role: "status", children: connecting && "Connecting to Jira…" })] }));
}
async function openNotebook(retrying = false) {
    if (connecting)
        return;
    connecting = true;
    if (retrying)
        showConnectionProblem();
    else
        root.render(_jsxs("main", { className: "notebook", style: theme, children: [_jsx("h1", { children: "As-Found" }), _jsx("p", { className: "status", role: "status", children: "Connecting to Jira\u2026" })] }));
    try {
        const context = await view.getContext();
        root.render(_jsx(App, { mode: context.moduleKey === "asfound-lab" ? "lab" : "panel", client: client }));
    }
    catch {
        connecting = false;
        showConnectionProblem();
    }
}
void openNotebook();
