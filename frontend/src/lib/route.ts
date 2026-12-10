import type { Tab } from "../components/TopBar";

// Routing lives in the URL hash so reloads and the back button keep the place:
//   #/            home
//   #/create      create an Agent Wallet
//   #/open        open one by id
//   #/w/<id>/<tab> one Agent Wallet (id url-encoded: it contains '#')

export type Route =
  | { name: "home" }
  | { name: "create" }
  | { name: "open" }
  | { name: "wallet"; id: string; tab: Tab };

const TABS: readonly Tab[] = ["panel", "requests", "activity", "policy"];

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "create") return { name: "create" };
  if (parts[0] === "open") return { name: "open" };
  if (parts[0] === "w" && parts[1]) {
    let id: string;
    try {
      id = decodeURIComponent(parts[1]);
    } catch {
      return { name: "home" };
    }
    const tab = TABS.find((x) => x === parts[2]) ?? "panel";
    return { name: "wallet", id, tab };
  }
  return { name: "home" };
}

export function routeHash(route: Route): string {
  switch (route.name) {
    case "home":
      return "#/";
    case "create":
      return "#/create";
    case "open":
      return "#/open";
    case "wallet":
      return `#/w/${encodeURIComponent(route.id)}/${route.tab}`;
  }
}
