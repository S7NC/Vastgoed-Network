export function readResultsPage(query: URLSearchParams) {
  const value = query.get("p") ?? "1";
  const number = Number(value);
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(number) ? number : 1;
}
