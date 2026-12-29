import { deleteBackup, type Backup } from './file/backups';
import { ask } from './file/disk';
import { element, trimToPicture } from './ui';

const TIME = new Intl.DateTimeFormat('ja', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 前に閉じたときに残った、保存していない絵を選ばせる。決めずに閉じたら、次に起動したときにまた尋ねる */
export function showRecovery(backups: readonly Backup[], restore: (backup: Backup) => void, failed: (error: unknown) => void): void {
  const dialog = element<HTMLDialogElement>('recovery-dialog');
  const list = element('recovery-list');
  list.replaceChildren(...backups.map((backup, i) => {
    const item = document.createElement('li');
    const image = document.createElement('canvas');
    const { width, height, data } = backup.thumbnail;
    Object.assign(image, { width, height });
    trimToPicture(image, 150 / 110); // style.css の #recovery-list canvas と同じ
    image.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
    const text = document.createElement('div');
    const name = document.createElement('b');
    name.textContent = backup.name;
    const time = document.createElement('span');
    time.className = 'note';
    time.textContent = `${TIME.format(backup.savedAt)} まで`;
    const row = document.createElement('div');
    row.className = 'row';
    const restoring = button('復元する', () => {
      dialog.close();
      restore(backup);
    });
    restoring.autofocus = i === 0;
    row.append(
      button('捨てる', () => {
        const discard = async () => {
          if (!await ask(`「${backup.name}」の保存していない変更を捨てますか? 元に戻せません。`, '捨てる')) return;
          // 消し終える前に一覧から外すと、すぐに閉じられたときに、捨てたはずの絵が次も出てくる
          await deleteBackup(backup.id);
          item.remove();
          if (list.children.length === 0) dialog.close();
        };
        discard().catch(failed);
      }),
      restoring,
    );
    text.append(name, time, row);
    item.append(image, text);
    return item;
  }));
  element('recovery-later').onclick = () => dialog.close();
  dialog.showModal();
}

function button(label: string, act: () => void): HTMLButtonElement {
  const made = document.createElement('button');
  made.type = 'button';
  made.textContent = label;
  made.addEventListener('click', act);
  return made;
}
