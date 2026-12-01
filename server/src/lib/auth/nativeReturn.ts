/** Native connector states remain random and single-use; the prefix selects only the UI return. */
export function connectorState(native: boolean, random: string): string {
  return native ? `n_${random}` : random;
}

export function connectorReturn(state: string | undefined, query: string, webBaseUrl: string): string {
  if (!state?.startsWith('n_')) return `${webBaseUrl}/settings?${query}`;
  return `com.companionintelligence.planning://auth/connector?${query}&flow_state=${encodeURIComponent(state)}`;
}
