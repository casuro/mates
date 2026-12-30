import "server-only";
import { s3Env } from "./env";
import { newUploadKey, presignDownload, presignUpload, s3ConfigFromEnv } from "./s3";

// Files live in the app's own folder of Mates' bucket. The browser uploads
// and downloads directly with short-lived URLs; the app stores only the key.
export const files = {
  // Returns where to PUT the file (with the same Content-Type header) and the
  // key to save in the database.
  async uploadUrl(input: { name: string; contentType: string }): Promise<{ key: string; url: string }> {
    const key = newUploadKey(input.name);
    const url = presignUpload(s3ConfigFromEnv(s3Env()), key, input.contentType, Date.now());
    return { key, url };
  },
  // A link that works for 15 minutes. Check the visitor may see the file first.
  async downloadUrl(key: string): Promise<string> {
    return presignDownload(s3ConfigFromEnv(s3Env()), key, Date.now());
  },
};
