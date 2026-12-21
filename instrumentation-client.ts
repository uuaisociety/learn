import { installAccessGuard } from "./components/hosted/session-access";

// Install before hydration, including the first requests from child effects.
if (process.env.LH_HOSTED === "1") installAccessGuard();
