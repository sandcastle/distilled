/**
 * Buildkite pagination -- hand-written.
 *
 * Buildkite's list operations take `page` / `per_page` and return the next
 * page's URL in the RFC 5988 `Link` response header (`rel="next"`). Generated
 * operations pass core's link strategy, which follows `rel="next"` until absent.
 */
export { paginateLink } from "@distilled.cloud/core/pagination";
