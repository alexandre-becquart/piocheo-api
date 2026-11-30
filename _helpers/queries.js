const cityCollation = { locale: 'fr', strength: 2 }
const equal = (a, b) => String(a) === String(b)

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Comparaison sans casse ni accents : « Éclipse » et « eclipse » se valent.
function plain(value) {
  return String(value).normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase()
}

// Initiale d'un titre pour la barre A–Z : « Éclipse » sous E, « L'Âge » sous L, « 7 Wonders » sous #.
// Les ponctuations de tête (guillemets, apostrophes…) sont ignorées ; un titre sans lettre ni chiffre va sous #.
function initial(name) {
  const first = plain(name).match(/[a-z0-9]/)?.[0] || '#'
  return /[a-z]/.test(first) ? first.toUpperCase() : '#'
}

// Filtre commun du Coin Table : recherche dans le titre et initiale, appliqués côté API avant la limite des listes.
function titleMatches(name, { q, letter }) {
  return (!q || plain(name).includes(plain(q.trim()))) && (!letter || initial(name) === letter)
}

module.exports = { cityCollation, equal, escapeRegex, plain, initial, titleMatches }
