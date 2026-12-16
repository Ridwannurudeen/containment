const query = new URLSearchParams(location.search);
const callbacks = new Set();
window.__fixtureCalls = [];
window.__bridge = {
  callBridge: async (name, args) => {
    window.__fixtureCalls.push({ name, args });
    if (name === "enableTheming") {
      document.documentElement.dataset.colorMode = query.get("theme") || "light";
      return;
    }
    if (name === "getContext") return { moduleKey: query.get("mode") === "lab" ? "asfound-lab" : "asfound-lookback", extension: { project: { id: "10000" } } };
    if (name === "invoke") return (await fetch("/fixture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })).json();
    if (name === "subscribeRealtimeChannel") {
      callbacks.add(args.onEvent);
      return { unsubscribe: async () => callbacks.delete(args.onEvent) };
    }
    if (name === "publishRealtimeChannel") { callbacks.forEach((callback) => callback({ changed: true })); return {}; }
    if (name === "open" || name === "navigate") return;
    throw new Error("Unmocked bridge call: " + name);
  },
};
