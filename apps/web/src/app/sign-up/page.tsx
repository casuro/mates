// There is one way in: signed out, every route shows Clerk's sign-in, which
// also signs a new person up. This address exists so that someone who types
// it lands at home once signed in, as /sign-in does, instead of on a 404.
export { default } from "../sign-in/page";
