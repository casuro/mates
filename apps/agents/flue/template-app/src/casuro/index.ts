// The Mates platform library: who the visitor is, AI, files and jobs.
// Import from "@/casuro" in server code only.
export { getVisitor, requireVisitor, VisitorRequiredError } from "./visitor";
export { ai, CasuroPlatformError, type ChatMessage } from "./platform";
export { files } from "./files";
export { signInUrl } from "./sign-in";
export { hasKey, keyFetch, keyFetcher, KeyMissingError } from "./keys";
export { jobs, isJob, jobOf, type Job, type EnqueueOptions } from "./jobs";
export type { Visitor } from "./signature";
