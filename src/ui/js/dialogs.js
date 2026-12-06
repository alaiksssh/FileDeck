import { h, button, icon, call } from './dom.js';
import { THEME_BASES, THEME_ACCENTS, previewOf } from './themes.js';
import { BASES, accentOn } from '/shared/themes.mjs';
import { dropdown } from './menu.js';
import { t, language } from './i18n.js';
import { LANGUAGES } from '/shared/i18n.mjs';
import { changePin, removePin } from './privacy.js';

export function openDialog(...children) {
  const dialog = h('dialog', {}, ...children);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function dialogHead({ title, symbol, tint = 'accent' }) {
  return h('header', { class: 'dialog-head', style: { '--tint': `var(--${tint})` } },
    h('span', { class: 'badge-icon' }, icon(symbol)),
    h('h2', {}, title));
}

/** With `confirmFirst`, Enter confirms at once. */
export function confirmAction({ title, text, action, symbol = 'trash', danger = true, confirmFirst = false }) {
  return new Promise((resolve) => {
    let result = false;
    const dialog = openDialog(
      dialogHead({ title, symbol, tint: danger ? 'low' : 'accent' }),
      h('p', {}, text),
      h('div', { class: 'dialog-actions' },
        button({ label: t('common.cancel'), autofocus: !confirmFirst, onClick: () => dialog.close() }),
        button({
          label: action,
          autofocus: confirmFirst,
          class: danger ? 'danger solid' : 'primary',
          onClick: () => {
            result = true;
            dialog.close();
          },
        })),
    );
    dialog.addEventListener('close', () => resolve(result));
  });
}

export function askText({ title, text, value = '', suggestions = [], action = t('common.ok'), symbol = 'pencil', maxLength }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { class: 'field', value, spellcheck: 'false', maxlength: maxLength, onInput: () => filter() });
    const submit = () => {
      result = input.value;
      dialog.close();
    };
    // In place of a datalist, whose list Windows draws in its own style.
    const known = suggestions.map((name) => h('button', {
      type: 'button',
      class: `tag ${name === value ? 'active' : ''}`,
      onClick: () => {
        input.value = name;
        submit();
      },
    }, name));
    const filter = () => {
      const typed = input.value.trim().toLowerCase();
      suggestions.forEach((name, i) => {
        known[i].hidden = typed !== value.toLowerCase() && !name.toLowerCase().includes(typed);
      });
    };
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      // Closing restores focus to the opener, which this Enter would otherwise click.
      event.preventDefault();
      event.stopPropagation();
      submit();
    });
    const dialog = openDialog(
      dialogHead({ title, symbol }),
      text && h('p', {}, text),
      input,
      known.length > 0 && h('div', { class: 'suggestions' }, known),
      h('div', { class: 'dialog-actions' },
        button({ label: t('common.cancel'), onClick: () => dialog.close() }),
        button({ label: action, class: 'primary', onClick: submit })),
    );
    input.select();
    dialog.addEventListener('close', () => resolve(result));
  });
}

export function openSettings(app) {
  const folders = h('div');
  const folderNote = h('p', { class: 'folder-note', hidden: true });

  // A background, then a main colour: the previews show the background with the colour chosen.
  const themes = h('div', { class: 'themes', role: 'radiogroup', 'aria-label': t('settings.background') });
  const accents = h('div', { class: 'accents', role: 'radiogroup', 'aria-label': t('settings.accent') });
  const renderThemes = () => {
    const accent = THEME_ACCENTS.find((item) => item.id === app.state.accent) || THEME_ACCENTS[0];
    // A small window drawn in the colours of a background, with the main colour as its bar.
    const preview = (id) => {
      const { bg, surface, text } = BASES[id].colors;
      return h('span', { class: 'theme-preview', style: { '--a': bg, '--b': surface, '--c': accentOn(id, accent.id), '--d': text } },
        h('i'), h('i'), h('i'));
    };
    themes.replaceChildren(...THEME_BASES.map((theme) => {
      const on = (app.state.theme || 'grey') === theme.id;
      // "Auto" shows both backgrounds it switches between, dark on the left.
      const look = theme.auto
        ? h('span', { class: 'theme-split' }, preview(BASES[theme.id].auto.dark), preview(BASES[theme.id].auto.light))
        : preview(theme.id);
      return h('button', {
        class: `theme ${on ? 'active' : ''}`,
        role: 'radio',
        'aria-checked': String(on),
        'data-theme': theme.id,
        title: theme.name,
        onClick: () => call('setTheme', theme.id),
      },
      look,
      h('span', {}, theme.name));
    }));
    accents.replaceChildren(...THEME_ACCENTS.map((item) => {
      const on = accent.id === item.id;
      return h('button', {
        class: `accent ${on ? 'active' : ''}`,
        role: 'radio',
        'aria-checked': String(on),
        'aria-label': item.name,
        'data-accent': item.id,
        title: item.name,
        style: { '--swatch': previewOf(app.state.theme || 'grey', item.id).accent },
        onClick: () => call('setAccent', item.id),
      });
    }));
  };

  // The PIN of locked things: made here, or changed, or removed (what was locked becomes hidden).
  const pinRow = h('div', { class: 'settings-buttons' });
  const renderPin = () => {
    const pin = app.rawState.privacy?.pin;
    pinRow.replaceChildren(
      button({ icon: 'lock', label: pin ? t('privacy.change') : t('privacy.create'), onClick: () => changePin(app) }),
      pin && button({ icon: 'lockOpen', label: t('privacy.remove'), onClick: () => removePin(app) }),
    );
  };

  // Access from a phone (remote.js): on or off, the addresses to type, the pairing code, the phones.
  const remoteBox = h('div', { class: 'remote-settings' });
  const remoteSwitch = h('input', {
    type: 'checkbox',
    onChange: async () => {
      remoteSwitch.disabled = true;
      await call('setRemote', remoteSwitch.checked);
      remoteSwitch.disabled = false;
    },
  });
  const deviceNames = {
    iphone: 'remote.device.iphone', ipad: 'remote.device.ipad', android: 'remote.device.android', other: 'remote.device.other',
  };
  const day = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const renderRemote = () => {
    const remote = app.rawState.remote || { on: false, devices: [], addresses: [] };
    remoteSwitch.checked = remote.on;
    // The native replaceChildren would write `false` as text: what is not shown is left out first.
    remoteBox.replaceChildren(...[
      remote.error && h('p', { class: 'folder-note remote-error' }, remote.error),
      remote.running && h('div', { class: 'remote-steps' },
        h('p', { class: 'settings-text' }, t('remote.step1')),
        ...(remote.addresses.length
          ? remote.addresses.map((address) => h('div', { class: 'folder-row remote-address', 'data-url': address.url },
            h('span', {}, h('b', {}, address.url),
              h('small', {}, address.tailscale ? t('remote.tailscale', { name: address.name }) : address.name))))
          : [h('p', { class: 'folder-note' }, t('remote.noNetwork'))]),
        h('p', { class: 'settings-text' }, t('remote.step2')),
        h('div', { class: 'remote-code-row' },
          h('output', { class: 'remote-code', 'aria-label': t('remote.code') }, remote.code.replace(/(\d{3})(\d{3})/, '$1 $2')),
          button({ icon: 'refresh', label: t('remote.newCode'), onClick: () => call('newRemoteCode') })),
        h('p', { class: 'settings-text' }, t('remote.firewall'))),
      remote.devices.length > 0 && h('h3', {}, t('remote.devices')),
      ...remote.devices.map((device) => h('div', { class: 'folder-row', 'data-device': device.id },
        h('span', {}, h('b', {}, t(deviceNames[device.kind] || deviceNames.other)),
          h('small', {}, t('remote.deviceSeen', { added: day.format(device.added), seen: day.format(device.seen || device.added) }))),
        button({ icon: 'close', title: t('remote.forget'), class: 'ghost', onClick: () => call('forgetRemote', device.id) }))),
    ].filter(Boolean));
  };

  const render = () => {
    renderThemes();
    renderPin();
    renderRemote();
    folders.replaceChildren(...app.state.folders.map((folder) => h('div', {
      class: `folder-row ${folder.online ? '' : 'offline'}`,
      'data-folder': folder.path,
    },
    h('span', {}, folder.online ? folder.path : t('settings.offline', { path: folder.path })),
    button({
      icon: 'close',
      title: t('settings.removeFolder'),
      class: 'ghost',
      onClick: () => call('removeFolder', folder.path),
    }))));
  };

  const dialog = openDialog(
    dialogHead({ title: t('settings.title'), symbol: 'gear' }),
    h('h3', {}, t('settings.language')),
    dropdown({
      class: 'language',
      title: t('settings.language'),
      value: language,
      options: LANGUAGES.map(({ id, name }) => ({ value: id, label: name })),
      // The main process opens the window again in that language.
      onChange: (id) => call('setLanguage', id),
    }),
    h('h3', {}, t('settings.folders')),
    h('p', { class: 'settings-text' }, t('settings.foldersText')),
    folders,
    button({
      icon: 'plus',
      label: t('settings.addFolder'),
      onClick: async () => {
        const { ok, value, error } = await call('addFolder');
        if (ok && value === 'canceled') return;
        folderNote.hidden = false; // In the dialog: a toast would sit under it.
        if (!ok) folderNote.textContent = error;
        else if (value === 'known') folderNote.textContent = t('settings.folderKnown');
        else if (value === 'added') folderNote.textContent = t('settings.folderAdded');
      },
    }),
    folderNote,
    h('h3', {}, t('settings.theme')),
    h('div', { class: 'stack' }, t('settings.background'), themes),
    h('div', { class: 'stack' }, t('settings.accent'), accents),
    h('h3', {}, t('privacy.settingsTitle')),
    h('p', { class: 'settings-text' }, t('privacy.settingsText')),
    pinRow,
    h('h3', {}, t('remote.title')),
    h('p', { class: 'settings-text' }, t('remote.text')),
    h('label', { class: 'switch remote-switch' }, h('span', {}, t('remote.switch')), remoteSwitch),
    remoteBox,
    h('h3', {}, t('shortcuts.title')),
    h('div', { class: 'settings-buttons' },
      button({ icon: 'keyboard', label: t('settings.showShortcuts'), onClick: () => call('showShortcuts') })),
    h('div', { class: 'dialog-actions' },
      button({ label: t('common.close'), class: 'primary', autofocus: true, onClick: () => dialog.close() })),
  );
  render();
  dialog.addEventListener('close', app.subscribe(render));
}
