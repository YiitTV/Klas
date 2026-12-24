/**
 * Klas defaults for every local launcher. Imported first, for its side effect.
 *
 * Usage reporting is off unless an operator sets VITE_DO_NOT_TRACK=0. The
 * launchers pass this on to the agent-server and the automation backend.
 */
process.env.VITE_DO_NOT_TRACK ??= "1";
process.env.AGENT_CANVAS_DISABLE_TELEMETRY ??=
  process.env.VITE_DO_NOT_TRACK === "1" ? "1" : "0";
