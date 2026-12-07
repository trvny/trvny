function mountEmbeds() {
    for (const root of document.querySelectorAll('[data-digest-embed]')) {
      const button = root.querySelector('button');
      const template = root.querySelector('template');
      if (!(button instanceof HTMLButtonElement) || !button.hidden || !(template instanceof HTMLTemplateElement)) continue;
      button.hidden = false;
      button.addEventListener('click', () => {
        button.replaceWith(template.content.cloneNode(true));
        const media = root.querySelector('iframe, video, img');
        if (media) {
          if (media.tagName === 'IMG') media.setAttribute('tabindex', '-1');
          media.focus();
        }
      }, { once: true });
    }
  }
  mountEmbeds();
  document.addEventListener('astro:page-load', mountEmbeds);
