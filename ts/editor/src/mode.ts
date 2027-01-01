export interface EditorShellContext {
  readonly topbar: HTMLElement;
  readonly stage: HTMLElement;
  readonly leftPanel: HTMLElement;
  readonly rightPanel: HTMLElement;
  readonly bottomPanel: HTMLElement;
  readonly fileActions: HTMLElement;
  readonly docStatus: HTMLElement;
  readonly modes: readonly EditorMode[];
  selectMode(id: string): void;
}

export interface EditorModeInstance {
  canUnmount?(): boolean;
  onAssetsRefreshed?(previousUrls: Map<string, string>): Promise<void> | void;
  dispose(): void;
}

export interface EditorMode {
  readonly id: string;
  readonly label: string;
  readonly route: string;
  mount(ctx: EditorShellContext): Promise<EditorModeInstance> | EditorModeInstance;
}
