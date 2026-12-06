import { runStartupUpdates } from "./startupUpdates";
import ErrorBoundary from "./components/ErrorBoundary";

function reportRuntimeError(message: string) {
  console.error(message);
  window.dispatchEvent(new CustomEvent("velum:runtime-error", { detail: { message } }));
}

window.addEventListener("error", (event) => {
  if (!event.message) return;
  reportRuntimeError(event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  reportRuntimeError(reason instanceof Error ? reason.message : String(reason));
});

async function bootstrap() {
  if (!await runStartupUpdates()) return;
  const [{ default: React }, { default: ReactDOM }, { default: App }, desktop, preferences] = await Promise.all([
    import("react"), import("react-dom/client"), import("./App"),
    import("./desktopHistory"), import("./preferences"),
  ]);
  await Promise.all([desktop.initializeDesktop(), preferences.initializePreferences(true)]);
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode><ErrorBoundary><App /></ErrorBoundary></React.StrictMode>,
  );
}
void bootstrap();
