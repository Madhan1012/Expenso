import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App.tsx";
import { applyTheme } from "./theme";
import { warmOfflineSnapshot } from "./api/client";
import {
  hydrateOfflineCacheMeta,
  requestPersistentStorage,
} from "./services/offlineCache";

applyTheme();

void requestPersistentStorage();
void hydrateOfflineCacheMeta();
setTimeout(() => {
  void warmOfflineSnapshot();
}, 600);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
