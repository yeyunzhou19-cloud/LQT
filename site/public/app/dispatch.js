/** Desktop entry for the same goal, task, and dispatch calls the web page uses. */

export {
  approveTask,
  authorizeTask,
  cancelTask,
  coreBearer as accountBearer,
  corePackageFile,
  dispatchTask,
  exportCoreAgent,
  loadExecution,
  taskStatusLabel,
} from "./goals.js";
export { createMemory, loadMemories, postMemoryAction } from "./memory.js";
