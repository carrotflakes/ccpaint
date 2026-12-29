import { isAssociated, openExtensionFolder, pickFolder, setAssociated } from './app';
import type { Settings } from './settings';
import { element } from './ui';

/** メニューのうち、Windows アプリだけにある項目 */
export function bindAppMenu(settings: Settings, changed: () => void, failed: (error: unknown) => void): void {
  element('app-menu').hidden = false;
  const reset = element('resetExtensionFolder');
  const show = () => {
    element('extension-folder').textContent = settings.extensionFolder || 'ドキュメント\\ccpaint\\extensions';
    reset.hidden = !settings.extensionFolder;
  };
  const use = (folder: string) => {
    settings.extensionFolder = folder;
    show();
    changed();
  };
  show();
  element('openExtensionFolder').addEventListener('click', () => void openExtensionFolder(settings.extensionFolder).catch(failed));
  element('pickExtensionFolder').addEventListener('click', () => void pickFolder().then((folder) => folder && use(folder)).catch(failed));
  reset.addEventListener('click', () => use(''));

  const associated = element<HTMLInputElement>('associated');
  const sync = () => isAssociated().then((on) => (associated.checked = on));
  associated.addEventListener('change', () => void setAssociated(associated.checked).catch(failed).then(sync).catch(failed));
  void sync().catch(failed);
}
