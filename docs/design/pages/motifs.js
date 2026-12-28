const motifs = {
  marigolds: 'Marigolds', chicken: 'Chicken', dahlias: 'Dahlias',
  monarch: 'Monarch butterfly', okra: 'Okra', zucchini: 'Zucchini plant and flower',
  cantaloupe: 'Cantaloupe plant', watermelon: 'Watermelon plant'
}
const requested = new URLSearchParams(location.search).get('motif')
let current = Object.hasOwn(motifs, requested) ? requested : null
function shuffle() {
  const choices = Object.keys(motifs).filter(key => key !== current)
  showMotif(choices[Math.floor(Math.random() * choices.length)])
}
function showMotif(key) {
  current = key
  const url = 'example.html?motif=' + key
  const frame = document.querySelector('#pages iframe')
  if (frame) {
    frame.contentWindow.location.replace(url)
    document.querySelector('#draft').href = url
    document.querySelector('#choice').value = key
    document.querySelector('#art').href = key + '.svg'
  } else {
    document.querySelector('footer img').src = key + '.svg'
    document.querySelector('h1 img').hidden = key === 'monarch'
  }
  history.replaceState(null, '', '?motif=' + key + location.hash)
}
const choice = document.querySelector('#choice')
if (choice) {
  for (const [key, label] of Object.entries(motifs)) choice.add(new Option(label, key))
  choice.onchange = () => showMotif(choice.value)
  document.querySelector('#shuffle').onclick = shuffle
}
if (current) showMotif(current)
else shuffle()
