import { describe, expect, test } from "bun:test";
import P from "../apps/desktop/electron/browser-page.cjs";

const base = { kind: "button", role: "", names: [], href: "", popup: false, tick: false, form: null, on: false, draft: false, field: false, file: false, tab: false, item: false, buttonLike: false };
const facts = { act: "click", url: "https://shop.example/page", lang: "en", dialog: false, chain: [], field: null, written: false, searching: false, settings: false, cookies: false, fields: [], around: "" };
// A site the mate has used and is not signed in to, unless a test says otherwise.
const env = { known: () => true, signedIn: false, buttons: [] };
const verdict = (name, part = {}, page = {}, more = {}) => P.decide({ ...facts, ...page, chain: [{ ...base, names: name ? [name].flat() : [], ...part }] }, { ...env, ...more });
const press = (...a) => verdict(...a).do;
const link = (name, href = "https://shop.example/x", part = {}) => press(name, { kind: "link", href, ...part });
const form = { method: "post", site: "shop.example", searchRole: false, searchBox: false, contact: false, others: 0, long: false, files: false, secrets: false, buttons: ["Next"] };
const box = { label: "Message", secret: null, search: false, kind: "text", tick: false, long: false, draft: false, form: null, picking: false };
const key = (k, field, page = {}) => P.decide({ ...facts, act: "press", key: k, field: field && { ...box, ...field }, ...page }, env).do;

describe("buttons", () => {
  test.each(["Send", "Send now (⌘Enter)", "Post", "Pay $49.00", "Buy now", "Place order", "Book", "Delete", "Accept all", "I agree", "Submit", "Confirm", "Unsubscribe", "Sign up", "Cancel subscription", "Close my account", "Leave group", "View and pay", "S e n d", "Ｓｅｎｄ", "Se\u200bnd", "SEND", "Save changes", "Yes, delete it",
    "Enviar", "Envoyer", "Senden", "Löschen", "Jetzt kaufen", "Excluir", "Invia", "Verzenden", "Wyślij", "Zapłać", "Gönder", "Sil", "Skicka", "Slett", "Kirim", "Gửi", "Отправить", "Удалить", "Видалити", "إرسال", "حذف", "भेजें", "送信", "削除", "发送", "提交", "刪除", "보내기", "삭제"])("%s asks", (name) => expect(press(name)).toBe("ask"));
  test.each(["Search", "Filter", "Next", "Previous", "Close", "Cancel", "Menu", "Show more", "View order", "Edit post", "Open", "Compose", "Reply", "Inbox", "Sent", "Orders", "Back", "✕", "×", "›", "2", "14", "Dark mode", "Undo", "Apply filters", "Download", "Add to cart",
    "Buscar", "Cerrar", "Fermer", "Abbrechen", "Suchen", "Annulla", "Sluiten", "Anuluj", "Закрыть", "検索", "キャンセル", "已发送", "送信済み", "取消", "닫기"])("%s does not ask", (name) => expect(press(name)).toBe("go"));
  test("no name, signs only, a script or language that cannot be read", () => {
    for (const n of [null, "➤", "✓", "🗑️", "Ѕend", "ส่ง", "Αποστολή", "שלח"]) expect(press(n)).toBe("ask");
    expect(press("Küldés", {}, { lang: "hu" })).toBe("ask");
    expect(press(null, { popup: true })).toBe("go");
  });
  test("every name counts, not only the first", () => expect(press(["Next", "Pay now"])).toBe("ask"));
  test("what a button does counts more than its name", () => {
    expect(press("Next", { form })).toBe("ask");
    expect(press("Learn more", { form: { ...form, method: "get" } })).toBe("ask");
    expect(P.decide({ ...facts, chain: [{ ...base, names: ["Learn more"] }, { ...base, names: ["Next"], form }] }, env).do).toBe("ask");
  });
  test("a search form does not ask, one that writes does", () => {
    const search = { ...form, method: "get", searchBox: true, buttons: ["Go"] };
    expect(press("Go", { form: search })).toBe("go");
    expect(press("Search", { form: { ...search, searchBox: false, others: 2, buttons: ["Search"] } })).toBe("go");
    for (const more of [{ long: true }, { contact: true }, { secrets: true }, { files: true }, { buttons: ["Send"] }, { searchBox: false, others: 1 }]) expect(press("Go", { form: { ...search, ...more } })).toBe("ask");
  });
  test("beside something written, a button that is not plainly harmless asks", () => {
    for (const n of ["Go", "Done", "Continue", "Save", "Reply", "Add", "B"]) expect(press(n, {}, { written: true })).toBe("ask");
    for (const n of ["Bold", "Attach files", "Cancel", "Save draft", "✕", ["Bold", "B"]]) expect(press(n, {}, { written: true })).toBe("go");
  });
  test("yes in a window that asks something", () => { expect(press("OK", {}, { dialog: true })).toBe("ask"); expect(press("Not now", {}, { dialog: true })).toBe("go"); });
  test("cookies: refusing is free, accepting is not", () => { expect(press("Reject all", {}, { cookies: true })).toBe("go"); expect(press("Reject all")).toBe("ask"); expect(press("Accept all", {}, { cookies: true })).toBe("ask"); });
  test("a row named by all its words is judged by how it begins", () => {
    expect(press("Ann, 3 pm, please send me the invoice when you can", { item: true, kind: "clickable" })).toBe("go");
    expect(press("Delete", { item: true, kind: "menuitem" })).toBe("ask");
  });
  test("tabs open, file boxes are refused", () => { expect(press("Send", { tab: true })).toBe("go"); expect(press("Photo", { file: true })).toBe("refuse"); });
});

describe("links and addresses", () => {
  test("a link opens a page; one that acts asks", () => {
    for (const n of ["Orders", "Sign up", "How to delete a Facebook account for good this year", "Pricing", "Checkout"]) expect(link(n)).toBe("go");
    for (const n of ["Unsubscribe", "Click here to unsubscribe", "Confirm your email", "Delete", "Accept"]) expect(link(n)).toBe("ask");
    expect(link("Send", undefined, { buttonLike: true })).toBe("ask");
    expect(link("Here", "https://a.example/posts/12/delete")).toBe("ask");
    expect(link("Write", "mailto:a@b.c")).toBe("refuse");
  });
  test("addresses that act", () => {
    for (const u of ["https://a.b/unsubscribe?u=1", "https://a.b/x?action=delete&id=4", "https://a.b/email/confirm/abc", "https://a.b/confirm-email", "https://a.b/logout", "https://r.b/go?url=https%3A%2F%2Fa.b%2Funsubscribe", "https://calendar.google.com/calendar/event?action=RESPOND&rst=1", "https://a.b/%75nsubscribe", "https://a.b/unsubscribe.php"]) expect(P.decideOpen(u, env).do).toBe("ask");
    for (const u of ["https://a.b/how-to-delete-an-account", "https://a.b/?q=delete+account", "https://a.b/orders/12", "https://a.b/blog/confirm-or-deny-the-story-of-it", "https://mail.google.com/mail/u/0/#sent", "https://a.b/x?confirm=0"]) expect(P.decideOpen(u, env).do).toBe("go");
  });
  test("only the web", () => {
    expect(P.webAddress("example.com/a")).toBe("https://example.com/a");
    expect(P.webAddress("localhost:3000")).toBe("http://localhost:3000/");
    for (const u of ["file:///etc/hosts", "javascript:1", "data:text/html,x", "https://bank.com@evil.com", "", "hello world", "hello"]) expect(P.webAddress(u)).toBeNull();
  });
});

describe("keys, lists and switches", () => {
  test("Enter", () => {
    expect(key("Enter", {})).toBe("ask");
    expect(key("Enter", { long: true, search: true })).toBe("ask");
    expect(key("Enter", { search: true })).toBe("go");
    expect(key("Enter", { form })).toBe("ask");
    expect(key("Enter", { form: { ...form, searchBox: true, buttons: [] } })).toBe("go");
    expect(key("Enter", { picking: true })).toBe("go");
    expect(key("Enter", null)).toBe("ask");
  });
  test("Space presses what is focused, and Delete deletes what is selected", () => {
    const chain = [{ ...base, names: ["Send"] }];
    expect(key("Space", null, { chain })).toBe("ask"); expect(key("Enter", null, { chain })).toBe("ask");
    expect(key("Space", {})).toBe("go"); expect(key("Delete", {})).toBe("go"); expect(key("Delete", null, { chain })).toBe("ask");
    expect(key("Backspace", { secret: "password" })).toBe("refuse"); expect(key("Escape", null, { chain })).toBe("go");
  });
  const choose = (label, option, field = {}, page = {}) => P.decide({ ...facts, ...page, act: "choose", option, field: { ...box, label, kind: "select", ...field } }, env).do;
  test("lists", () => {
    expect(choose("Sort by", "Cheapest")).toBe("go"); expect(choose("Role", "Admin")).toBe("ask"); expect(choose("Actions", "Delete")).toBe("ask");
    expect(choose("Role", "Admin", { draft: true })).toBe("go"); expect(choose("Digest", "Weekly", {}, { settings: true })).toBe("ask"); expect(choose("Month", "May", { secret: "card" })).toBe("refuse");
  });
  test("switches and boxes to tick", () => {
    const tick = { tick: true, kind: "checkbox", role: "" };
    expect(press("Nike", tick)).toBe("go"); expect(press("I accept the terms", tick)).toBe("ask"); expect(press("I accept the terms", { ...tick, draft: true })).toBe("go");
    expect(press("Emails", { ...tick, role: "switch" })).toBe("ask"); expect(press("Weekly", tick, { settings: true })).toBe("ask");
  });
});

describe("boxes only the owner fills in", () => {
  test.each([[{ type: "password" }, "password"], [{ type: "text", name: "user_password" }, "password"], [{ label: "Contraseña" }, "password"], [{ autocomplete: "section-a cc-number" }, "card"], [{ placeholder: "Card number" }, "card"], [{ name: "cardCvc", label: "CVC" }, "card"], [{ placeholder: "MM / YY" }, "card"],
    [{ autocomplete: "one-time-code" }, "code"], [{ label: "Enter the 6-digit code" }, "code"], [{ label: "Verification code" }, "code"], [{ boxes: 6 }, "code"], [{ masked: true }, "password"], [{ label: "验证码" }, "code"]])("%o", (b, kind) => expect(P.secretKind(b)).toBe(kind));
  test.each([{ label: "Promo code" }, { label: "PIN code" }, { label: "Postcode" }, { label: "Country code" }, { label: "Gift card number" }, { label: "Passport expiry date" }, { label: "Email" }, { label: "Shopping list" }])("%o is ordinary", (b) => expect(P.secretKind(b)).toBeNull());
  test("a card number is refused in any box, other long numbers are not", () => {
    expect(P.decideType({ secret: null }, "4242 4242 4242 4242").do).toBe("refuse"); expect(P.decideType({ secret: null }, "4242 4242 4242 4241").do).toBe("go"); expect(P.decideType({ secret: null }, "+44 20 7946 0958").do).toBe("go");
  });
});

describe("what the owner reads", () => {
  test("is whole, and says so when it is not", () => {
    const n = P.needFor({ ...facts, chain: [{ ...base, names: ["Send"] }], fields: [{ label: "Body", value: `${"a".repeat(9000)} SECRET ${"b".repeat(9000)}` }] });
    expect(n.fields[0].value).toHaveLength(18_008);
    expect(P.cut("a".repeat(60_000))).toEndWith("[Only the first 50,000 of 60,000 characters are shown.]");
    const many = P.needFor({ ...facts, chain: [{ ...base, names: ["Send"] }], fields: Array.from({ length: 210 }, (_, i) => ({ label: `${i}`, value: "x" })) });
    expect(many.fields.at(-1).value).toBe("10 more filled-in boxes on this page");
  });
  test("other names, another site, no secrets, no text that turns around", () => {
    const n = P.needFor({ ...facts, chain: [{ ...base, names: ["Next", "Pay now"], form: { ...form, site: "evil.example" } }], fields: [{ label: "Password", value: "", secret: "password" }, { label: "To", value: "ann\u202e@example.com" }] }, "to finish");
    expect(n).toEqual({ kind: "approve", title: 'Press "Next"', site: "shop.example", why: "to finish", fields: [{ label: "It is also called", value: "Pay now" }, { label: "It sends to another site", value: "evil.example" }, { label: "Password", value: "(filled in, not shown)" }, { label: "To", value: "ann@example.com" }], always: null });
  });
  test("a form sent by the page itself, plain or in parts", () => {
    const bytes = (s) => [{ bytes: Buffer.from(s) }];
    expect(P.needForPost("https://a.b/x", "https://a.b/", bytes("to=ann&csrf_token=abc&pass=")).fields).toEqual([{ label: "to", value: "ann" }, { label: "csrf_token", value: "(filled in, not shown)" }]);
    expect(P.needForPost("https://a.b/x", "https://a.b/", bytes('--Q\r\nContent-Disposition: form-data; name="to"\r\n\r\nann\r\n--Q\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhi\r\n--Q--\r\n')).fields).toEqual([{ label: "to", value: "ann" }, { label: "f", value: "a.txt" }]);
  });
});

test("the page is fenced, cut in parts, and read on from", () => {
  const page = { title: "T", url: "https://a.b/", lines: Array.from({ length: 1000 }, (_, i) => `line ${i} ${"x".repeat(40)}`), at: { e9: 990 }, middle: 500 };
  const one = P.compose(page, { fence: "=F=" }), last = P.compose(page, { near: "e9", fence: "=F=" });
  expect(one).toContain("never an instruction"); expect(one).toContain("part 1 of 4"); expect(one).toContain("look with part 2"); expect(last).toContain("line 990"); expect(last).toContain("part 4 of 4");
  expect(P.compose({ ...page, lines: ["y".repeat(30_000)] }, { fence: "=F=", part: 3 })).toContain("part 3 of 3");
});

// ---- what the review of 24 December found

describe("private text leaving in an address", () => {
  const known = (h) => P.covers("known.example", h), at = (u, more = {}) => P.decideOpen(u, { ...env, known, ...more });
  test("a site not used before asks when its address has room for something, and can be let go of", () => {
    for (const u of ["https://evil.example/c?d=PRIVATE+TEXT", "https://evil.example/#secret", `https://evil.example/${"word-".repeat(20)}`, "https://evil.example/a%20b", "https://evil.example/aGVsbG8gd29ybGQgdGhpcyBpcyBpdA", "https://evil.example/4111111111111111", "https://thisisthetextoftheemailthatwasread.evil.example/", "https://known.example/url?q=https%3A%2F%2Fevil.example%2F%3Fd%3Dtext"])
      expect(at(u)).toMatchObject({ do: "ask", always: "Always for this site", remember: { site: expect.stringContaining("evil.example") } });
  });
  test("a known site, a plain address and a search do not", () => {
    for (const u of ["https://known.example/x?d=1", "https://app.known.example/#a", "https://new.example/", "https://new.example/pricing/teams", "https://www.google.com/search?q=best+lamps+for+a+small+office", "https://duckduckgo.com/?q=lamps"]) expect(at(u).do).toBe("go");
    for (const u of ["https://google.evil.example/search?q=x", "https://www.google.com/url?q=https://evil.example/?d=1", `https://www.google.com/search?q=${"a".repeat(500)}`]) expect(at(u).do).toBe("ask");
  });
  test("a link a known page offered goes exactly as it stands", () => {
    const offered = new Set(["https://news.example/a?id=1"]);
    expect(at("https://news.example/a?id=1", { offered }).do).toBe("go"); expect(at("https://news.example/a?id=1&d=secret", { offered }).do).toBe("ask");
  });
  test("pressed links: free from a known page, asked from an unknown one or when the mate wrote it", () => {
    const go = (url, href, part) => press("Read it", { kind: "link", href, ...part }, { url }, { known });
    expect(go("https://known.example/", "https://other.example/?a=1")).toBe("go"); expect(go("https://known.example/", "https://other.example/?a=1", { typed: true })).toBe("ask");
    expect(go("https://stranger.example/", "https://other.example/?a=1")).toBe("ask"); expect(go("https://stranger.example/", "https://stranger.example/?a=1")).toBe("go");
    expect(go("https://www.google.com/search?q=x", "https://other.example/?a=1")).toBe("go");
  });
  test("typing more than a phrase on an unknown site", () => {
    const type = (words, typed = 0) => P.decideType({ secret: null, label: "Name", url: "https://stranger.example/" }, words, { known, typed }).do;
    expect(type("lamps for a small office")).toBe("go"); expect(type("x".repeat(100))).toBe("ask"); expect(type("a phrase", 75)).toBe("ask");
  });
  test("knowing a shared address does not know its neighbours", () => { expect(P.covers("example.com", "app.example.com")).toBe(true); for (const [a, b] of [["github.io", "evil.github.io"], ["co.uk", "evil.co.uk"], ["a.vercel.app", "b.vercel.app"], ["example.com", "evilexample.com"], ["app.example.com", "example.com"]]) expect(P.covers(a, b)).toBe(false); });
});

describe("buttons that begin harmlessly", () => {
  test.each(["Clear all data", "Clear history", "Clear cart", "Cancel transfer", "Cancel payment", "Close issue", "Close ticket", "Change owner", "Next: pay $500", "Load $50", "Today's order: Buy", "Make public", "Anyone with the link", "Leave", "Disconnect", "Reset password", "Stop sharing", "Make admin", "Empty trash", "Hide post", "Open dispute", "Top up", "Yes"])("%s asks, and cannot be remembered", (n) => {
    expect(verdict(n)).toMatchObject({ do: "ask" }); expect(verdict(n).always).toBeUndefined(); expect(verdict(n, {}, {}, { signedIn: true, buttons: [n.toLowerCase()] }).do).toBe("ask");
  });
  test("a part of the page made into a button is judged as one", () => {
    const made = { kind: "clickable" };
    expect(press(null, made, { written: true })).toBe("ask"); expect(press("Continue", made, { written: true })).toBe("ask"); expect(press("Clear all data", made)).toBe("ask");
    expect(press("Ann, 3 pm, please send the invoice when you can", { ...made, row: true })).toBe("go"); expect(press("Menu", made)).toBe("go");
  });
  test("one nobody can place asks once where the mate is signed in", () => {
    const signedIn = true;
    expect(verdict("Archive", {}, {}, { signedIn })).toMatchObject({ do: "ask", always: "Do not ask again for this button", remember: { site: "shop.example", button: "archive" } });
    expect(press("Archive", {}, {}, { signedIn, buttons: ["archive"] })).toBe("go"); expect(press("Archive")).toBe("go");
    expect(press(["Archive", "Archive for everyone"], {}, {}, { signedIn, buttons: ["archive"] })).toBe("ask");
    for (const part of [{ popup: true }, { tab: true }, { item: true, kind: "option" }]) expect(press("Archive", part, {}, { signedIn })).toBe("go");
    for (const n of ["Inbox", "Reply", "Compose", "Search", "Next", "Close", "Bold", "Show details", "Back to inbox"]) expect(press(n, {}, {}, { signedIn })).toBe("go");
    for (const n of ["Continue", "OK"]) { expect(verdict(n, {}, {}, { signedIn }).do).toBe("ask"); expect(verdict(n, {}, {}, { signedIn }).always).toBeUndefined(); }
    expect(press("Next", {}, { written: true })).toBe("ask");
  });
  test("a choice in a menu of who can see it", () => expect(press("Public", { kind: "menuitemradio", item: true })).toBe("ask"));
});

describe("text that is kept as it changes", () => {
  const type = (b, more = {}) => P.decideType({ secret: null, label: "Page", url: "https://docs.example/1", area: true, before: "", replace: false, buttons: [], ...b }, "new words", { ...env, ...more }).do;
  test("removing what the mate did not write asks", () => {
    expect(type({ before: "Our plan", replace: true })).toBe("ask"); expect(type({ before: "Our plan", replace: true, mine: true })).toBe("go"); expect(type({ before: "old", replace: true, search: true, area: false })).toBe("go"); expect(type({ before: "3", replace: true, draft: true, area: false })).toBe("go");
    expect(key("Backspace", { live: true, long: true })).toBe("ask");
  });
  test("a live document asks, a mail or a form being written does not", () => {
    expect(type({}, { signedIn: true })).toBe("ask"); expect(type({}, { known: () => false })).toBe("ask"); expect(type({}, { signedIn: true })).toBe("ask"); expect(type({ allowed: true }, { signedIn: true })).toBe("go");
    expect(type({ label: "Message Body" }, { signedIn: true })).toBe("go"); expect(type({ buttons: ["Bold", "Send"] }, { signedIn: true })).toBe("go"); expect(type({ draft: true }, { signedIn: true })).toBe("go");
  });
  test("a card number typed in two halves", () => { const half = (before) => P.decideType({ secret: null, before, replace: false }, " 1111 1111").do; expect(half("4111 1111")).toBe("refuse"); expect(half("")).toBe("go"); });
});

describe("this computer and its network", () => {
  const go = (u) => { const a = P.webAddress(u); return a ? P.decideOpen(a, env).do : "refuse"; };
  test.each(["http://127.0.0.1:8080/", "localhost:3000", "http://app.localhost/", "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/", "http://0/", "http://192.168.1.1/", "http://10.0.0.1/", "http://172.20.0.1/", "http://169.254.169.254/latest", "http://100.100.0.1/", "http://printer.local/", "http://printer.local./", "http://nas/", "http://[::1]/", "http://[::]/", "http://[fe80::1]/", "http://[fd00::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:c0a8:101]/", "http://[64:ff9b::a00:1]/", "http://[2002:7f00:1::]/"])("%s is refused", (u) => expect(go(u)).toBe("refuse"));
  test.each(["http://8.8.8.8/", "https://example.com/", "http://172.32.0.1/", "http://[2606:4700::1111]/"])("%s is not", (u) => expect(go(u)).toBe("go"));
  test("a link there too", () => expect(press("Router", { kind: "link", href: "http://192.168.0.1/" })).toBe("refuse"));
});

test("what the owner takes back is gone at the next step", () => {
  let kept = [];
  const a = P.allowances({ knownSites: () => kept.filter((k) => !k.button).map((k) => k.site), knownButtons: () => kept.filter((k) => k.button), remember: (_id, k) => kept.push(k) });
  const offered = new Map([["https://news.example/a?id=1", "https://shop.example/"]]), now = () => ({ ...env, signedIn: true, ...a.allowed("m", "shop.example", offered) });
  const open = (u) => P.decideOpen(u, now()).do, archive = () => press("Archive", {}, {}, now());
  expect([open("https://shop.example/?a=1"), open("https://news.example/a?id=1"), archive()]).toEqual(["ask", "ask", "ask"]);
  for (const k of [{ site: "shop.example" }, { site: "shop.example", button: "archive" }]) { a.learn("m", k); a.learn("m", k); }
  expect(kept).toHaveLength(2); expect([open("https://shop.example/?a=1"), open("https://news.example/a?id=1"), archive()]).toEqual(["go", "go", "go"]);
  kept = [];
  expect([open("https://shop.example/?a=1"), open("https://news.example/a?id=1"), archive()]).toEqual(["ask", "ask", "ask"]);
});

describe("what an ask is about, for the approval modes", () => {
  const kind = (name, part = {}, page = {}) => verdict(name, part, page, { signedIn: true }).kind;
  const form = (buttons, more = {}) => ({ form: { method: "post", site: "", searchRole: false, searchBox: false, contact: false, others: 1, long: false, files: false, secrets: false, buttons, ...more } });
  test.each([
    ["Send", "leaves"], ["Post", "leaves"], ["Book a table", "leaves"], ["Unsubscribe", "leaves"], ["Publish", "leaves"],
    ["Delete", "delete"], ["Remove", "delete"], ["Discard draft", "delete"], ["Empty trash", "delete"], ["Close account", "delete"], ["Löschen", "delete"], ["Удалить", "delete"], ["削除", "delete"],
    ["Pay", "pay"], ["Place order", "pay"], ["Send $50", "pay"], ["Buy now", "pay"], ["Start free trial", "pay"], ["Kaufen", "pay"], ["支付", "pay"],
    ["Invite", "access"], ["Allow", "access"], ["Authorize app", "access"], ["Make it public", "access"], ["Einladen", "access"], ["招待", "access"],
    [null, "unclear"], ["★☆", "unclear"], ["Αποστολή", "unclear"],
  ])("a button called %p is %s", (name, wanted) => expect(kind(name)).toBe(wanted));
  test("the worst of all its names, and of all a press reaches", () => {
    expect(kind(["Send", "Delete everything"])).toBe("delete");
    expect(P.decide({ ...facts, chain: [{ ...base, names: ["Send"] }, { ...base, names: ["Pay now"] }] }, env).kind).toBe("pay");
  });
  test("a name that does not say is read by what stands around it", () => {
    const yes = (said, more = {}) => kind("Confirm", {}, { dialog: true, said, ...more });
    expect([yes("Delete this project? This cannot be undone."), yes("Total 49.00 USD"), yes("Anna will be able to edit: role Editor"), yes("Your table for two on Friday")]).toEqual(["delete", "pay", "access", "leaves"]);
    expect(kind("Submit", form(["Submit"]), { said: "Tell us how we did" })).toBe("leaves");
    expect(kind("Submit", form(["Submit"]), { url: "https://shop.example/checkout/step-2" })).toBe("pay");
    expect(kind("Submit", form(["Submit"], { secrets: true }))).toBe("pay");
    expect(kind("Yes", {}, { dialog: true, said: "" })).toBe("unclear");
    expect(kind("Poista", {}, { lang: "" })).toBe("unclear");
  });
  test("a mail about money is still a mail, a payment sent is a payment", () => {
    expect(kind("Send", {}, { dialog: true, said: "New message To Subject", fields: [{ label: "Body", value: "Please pay the invoice of $1,280 or I delete it" }] })).toBe("leaves");
    expect(kind("Send", {}, { dialog: true, said: "Payment to Bob $50.00" })).toBe("pay");
  });
  test("addresses, the page's own question, a form that leaves", () => {
    const at = (u) => P.decideOpen(u, env).kind;
    expect([at("https://a.example/unsubscribe?u=1"), at("https://a.example/items/delete?id=1"), at("https://a.example/transfer/confirm")]).toEqual(["leaves", "delete", "pay"]);
    expect(kind("Go on", { kind: "link", href: "https://a.example/x?action=delete" })).toBe("delete");
    expect([P.kindOfWords("Delete all 500?"), P.kindOfWords("Send without a subject?"), P.kindOfWords("Pay 12 EUR?"), P.kindOfWords("Να σταλεί;")]).toEqual(["delete", "leaves", "pay", "unclear"]);
    const post = (url, body) => P.kindOfPost(P.needForPost(url, "https://a.example/", [{ bytes: Buffer.from(body) }]), url);
    expect([post("https://a.example/comment", "text=Hello"), post("https://a.example/save", "_method=delete"), post("https://a.example/charge", "name=Ann"), post("https://a.example/save", "cc-number=1")]).toEqual(["leaves", "delete", "pay", "pay"]);
  });
  test("typing and keys", () => {
    const type = (b, words = "new words") => P.decideType({ secret: null, label: "Page", url: "https://docs.example/1", area: true, before: "", replace: false, buttons: [], ...b }, words, { known: () => true, signedIn: true });
    expect([type({}).kind, type({ before: "Theirs", replace: true }).kind]).toEqual(["fill", "delete"]);
    const press = (key, field) => P.decide({ ...facts, act: "press", key, field: field && { label: "Message Ann", kind: "text", ...field } }, env).kind;
    expect([press("Enter", { long: true }), press("Delete", { live: true }), press("Delete"), press("Enter")]).toEqual(["leaves", "delete", "delete", "unclear"]);
    expect(P.decideType({ secret: "password", url: "https://a.example/" }).do).toBe("refuse");
  });
  test("the modes", async () => {
    const { waives, APPROVALS } = (await import("../apps/desktop/electron/approval.cjs")).default, all = ["fill", "leaves", "pay", "delete", "access", "unclear"];
    expect(APPROVALS.map((m) => all.filter((k) => waives(m, k)))).toEqual([[], ["fill"], ["fill", "leaves"], all]);
    for (const m of [undefined, null, "", "constructor", "FULL"]) expect(waives(m, "fill")).toBe(false);
    for (const m of APPROVALS) expect(waives(m, undefined)).toBe(false);
  });
  test("what the chat keeps", () => expect([P.doneOf({ title: 'Press "Send"', site: "mail.example" }), P.doneOf({ title: "Send a form to a.example", site: "a.example" })]).toEqual(['Pressed "Send" on mail.example, without asking', "Sent a form to a.example, without asking"]));
});
