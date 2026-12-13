// The cover comes from the card. Add the rest of each bungalow's photos here.
const additionalPhotos = {
  b1: [],
  b2: [],
  b3: []
};

const field = id => document.getElementById(id);
const dialog = field('bungalow-gallery');
const photo = field('bungalow-gallery-image');
const caption = field('bungalow-gallery-caption');
const navigation = field('bungalow-gallery-nav');
const count = field('bungalow-gallery-count');
let photos = [];
let selected = 0;

function showPhoto(index) {
  selected = (index + photos.length) % photos.length;
  const { src, alt } = photos[selected];
  photo.src = src;
  photo.alt = alt;
  caption.textContent = alt;
  count.textContent = (selected + 1) + ' / ' + photos.length;
}

document.querySelector('.bungalow-grid').addEventListener('click', event => {
  const card = event.target.closest('[data-gallery]');
  if (!card) return;
  const opener = card.querySelector('.gallery-opener');
  const action = event.target.closest('a, button');
  if (action && action !== opener) return;

  const cover = opener.querySelector('img');
  photos = [{ src: cover.src, alt: cover.alt }, ...additionalPhotos[card.dataset.gallery]];
  field('bungalow-gallery-title').textContent = card.querySelector('h3').textContent;
  navigation.hidden = photos.length < 2;
  showPhoto(0);
  opener.focus({ preventScroll: true });
  dialog.showModal();
});

field('bungalow-gallery-prev').addEventListener('click', () => showPhoto(selected - 1));
field('bungalow-gallery-next').addEventListener('click', () => showPhoto(selected + 1));
dialog.addEventListener('keydown', event => {
  if (photos.length < 2) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    showPhoto(selected + (event.key === 'ArrowLeft' ? -1 : 1));
  }
});
dialog.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
});
