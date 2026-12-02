export type Attention = { date: string; type: string };
export type External<T> = { status: 'available'; data: T } | { status: 'absent' | 'error' };
export type Profiles = { insurance: External<{ insurer: string }>; hc: External<{ attentions: Attention[] }> };
