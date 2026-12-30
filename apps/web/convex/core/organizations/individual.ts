import { ensureOwnOrganization } from "./main";

// The address the iPhone app's first build calls at its welcome screen. Personal accounts are gone:
// it is ensureOwnOrganization, the organization everybody starts with.
// Remove once no build in use calls it.
export const getOrCreateIndividualAccount = ensureOwnOrganization;
