/** Where a provider sends people back to. Shown to copy, so it is the address this page was opened at. */
export const returnAddress = () => `${window.location.origin}/api/session/return`;
export const joinLink = (token: string) => `${window.location.origin}/join/${token}`;
export const newPasswordLink = (token: string) => `${window.location.origin}/new-password/${token}`;
