// Who runs a site, as far as its address tells: shared by the crawl, the ranking and outreach.

// Unrelated owners share these hosts by path, so one origin there does not mean one publisher.
export const SHARED_HOSTS = new Set(["cdn.jsdelivr.net", "unpkg.com", "raw.githubusercontent.com", "raw.githack.com", "rawcdn.githack.com", "cdn.statically.io", "storage.googleapis.com", "s3.amazonaws.com"]);

// Hosts many unrelated people share: two sites under one of these are not the same owner.
const SHARED = /(^|\.)(blogspot\.(com(\.[a-z]{2})?|co\.[a-z]{2}|[a-z]{2})|wordpress\.com|surge\.sh|glitch\.me|fly\.dev|herokuapp\.com|azurewebsites\.net|azurestaticapps\.net|gitlab\.io|lovable\.app|replit\.app|hf\.space|github\.io|pages\.dev|vercel\.app|netlify\.app|web\.app|firebaseapp\.com|workers\.dev|run\.app|is-a\.dev|onrender\.com|cloudfront\.net|amazonaws\.com)$/i;
// Two-part public suffixes (co.uk, com.au): the owner's name is the label before them.
const TWO_PART = /(^|\.)(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/;

/** The domain its owner controls: the registrable domain, or the whole host on a shared one. */
export function domainOf(hostname) {
  const host = hostname.replace(/\.$/, "");
  return SHARED.test(host) ? host : host.split(".").slice(TWO_PART.test(host) ? -3 : -2).join(".");
}

/** "user/repo" for a site served from a GitHub repo through raw.githubusercontent.com or jsDelivr. */
export function cdnRepo(site) {
  const cdn = site.match(/^https:\/\/(?:raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/|cdn\.jsdelivr\.net\/gh\/([\w.-]+)\/([\w.-]+?)(?:@|\/))/i);
  return cdn ? `${cdn[1] ?? cdn[3]}/${cdn[2] ?? cdn[4]}` : null;
}

/** One key per owner: the GitHub account behind a path-shared host (or the site itself when none is
 * known), else the domain. */
export function ownerOf(siteBase) {
  const { hostname } = new URL(siteBase);
  if (!SHARED_HOSTS.has(hostname)) return domainOf(hostname);
  const repo = cdnRepo(siteBase);
  return repo ? `github:${repo.split("/")[0].toLowerCase()}` : siteBase;
}
