/** Stand-ins for `vscode.WebviewView` and its webview, driven by hand from the tests. */
import { EventEmitter } from './vscodeStub';

export class FakeWebview {
  options: { enableScripts?: boolean; localResourceRoots?: { fsPath: string }[] } = {};
  html = '';
  readonly cspSource = 'vscode-webview://test';
  readonly posted: Record<string, unknown>[] = [];
  private readonly messages = new EventEmitter<unknown>();
  readonly onDidReceiveMessage = this.messages.event;

  postMessage(message: Record<string, unknown>): Promise<boolean> {
    this.posted.push(message);
    return Promise.resolve(true);
  }

  asWebviewUri(uri: { path: string }): { toString(): string } {
    return { toString: () => `webview:${uri.path}` };
  }

  /** Delivers a message as the page's script would. */
  receive(message: unknown): void {
    this.messages.fire(message);
  }

  get types(): string[] {
    return this.posted.map((m) => String(m.type));
  }
}

export class FakeView {
  readonly webview = new FakeWebview();
  visible = true;
  showCalls = 0;
  private readonly visibility = new EventEmitter<void>();
  private readonly disposal = new EventEmitter<void>();
  readonly onDidChangeVisibility = this.visibility.event;
  readonly onDidDispose = this.disposal.event;

  show(): void {
    this.showCalls += 1;
    this.visible = true;
  }

  /** VS Code tears the page down when the panel is hidden. */
  hide(): void {
    this.visible = false;
    this.visibility.fire();
  }

  destroy(): void {
    this.disposal.fire();
  }
}
