const Joi = require('joi')
const Table = require('../models/Table')
const Game = require('../models/Game')
const Event = require('../models/Event')
const User = require('../models/User')
const { fail, missing } = require('../_helpers/http')
const { id, label, letter, date, input, lookupId } = require('../_helpers/validation')
const { cityCollation, equal, titleMatches } = require('../_helpers/queries')
const mongoose = require('mongoose')
const tableScope = require('../_helpers/tableScope')
const { notify } = require('../services/notifications')

const roomAvailable = { $lt: [
  { $size: { $filter: { input: '$members', as: 'member', cond: { $eq: ['$$member.status', 'accepted'] } } } },
  '$capacity',
] }

function tableView(table, user) {
  const host = user && equal(user._id, table.host)
  const membership = user && table.members.find(member => equal(member.user, user._id))
  const accepted = table.members.filter(member => member.status === 'accepted')
  return {
    ...table,
    address: host || membership?.status === 'accepted' ? table.address : undefined,
    members: host ? table.members : accepted,
    membership: membership?.status || null,
    remaining: table.capacity - accepted.length,
  }
}

async function getTable(req) {
  const table = await Table.findOne({ _id: lookupId(req.params.id), ...tableScope(req.user) }).populate('game').lean()
  if (!table) throw missing()
  return table
}

async function list(req, res) {
  const filters = input(Joi.object({
    game: id, event: id, view: Joi.string().valid('open', 'circle', 'mine'), city: label,
    // Coin Table : recherche sur le titre du jeu et initiale (A à Z, # pour un chiffre), avant la limite de 60.
    q: Joi.string().trim().max(100).allow(''), letter,
  }), req.query)
  // « mine » : l'agenda personnel de Mon espace (tables organisées, places demandées, invitations, participations).
  if (filters.view === 'mine' && !req.user) throw fail(401, 'Connecte-toi pour voir tes parties.')
  const query = filters.view === 'mine' ? { starts: { $gte: new Date() }, $or: [
    { host: req.user._id },
    { members: { $elemMatch: { user: req.user._id, status: { $in: ['pending', 'invited', 'accepted'] } } } },
  ] } : { ...tableScope(req.user), starts: { $gte: new Date() } }
  if (filters.game) query.game = filters.game
  if (filters.event) query.event = filters.event
  if (filters.city) query.city = filters.city
  if (filters.view === 'open' || filters.view === 'circle') query.visibility = filters.view === 'circle' ? 'private' : 'open'
  if (filters.q || filters.letter) {
    const games = await Game.find(filters.game ? { _id: filters.game } : {}).select('name').lean()
    query.game = { $in: games.filter(game => titleMatches(game.name, filters)).map(game => game._id) }
  }
  const tables = await Table.find(query).collation(cityCollation).populate('game').sort('starts').limit(60).lean()
  res.json(tables.map(table => tableView(table, req.user)))
}

// Villes proposées par le sélecteur du Coin Table : celles des tables visibles et des événements à venir.
async function cities(req, res) {
  const upcoming = { starts: { $gte: new Date() } }
  const [fromTables, fromEvents] = await Promise.all([
    Table.distinct('city', { ...tableScope(req.user), ...upcoming }),
    Event.distinct('city', upcoming),
  ])
  const seen = new Map()
  for (const city of [...fromTables, ...fromEvents]) {
    const key = city.trim().toLocaleLowerCase('fr-BE')
    if (key && !seen.has(key)) seen.set(key, city.trim())
  }
  res.json([...seen.values()].sort((a, b) => a.localeCompare(b, 'fr-BE')))
}

async function create(req, res) {
  const data = input(Joi.object({
    game: id.required(), starts: date.required(), capacity: Joi.number().integer().min(1).max(30).required(),
    city: label.required(), venue: label.required(), address: label.allow(''),
    visibility: Joi.string().valid('open', 'private').required(), event: id,
  }), req.body)
  const game = await Game.findById(data.game).lean()
  if (!game) throw missing()
  if (data.starts <= new Date() || data.capacity < game.minPlayers || data.capacity > game.maxPlayers) {
    throw fail(400, 'Choisis une date future et une capacité adaptée au jeu.')
  }
  if (data.event && !await Event.exists({ _id: data.event, host: req.user._id })) throw missing()
  const table = await Table.create({
    ...data, host: req.user._id, members: [{ user: req.user._id, name: req.user.name, status: 'accepted' }],
  })
  res.status(201).json({ id: table._id })
}

async function detail(req, res) {
  res.json(tableView(await getTable(req), req.user))
}

async function requestSeat(req, res) {
  const table = await getTable(req)
  const updated = await Table.updateOne({
    _id: table._id, visibility: 'open', starts: { $gt: new Date() }, 'members.user': { $ne: req.user._id }, $expr: roomAvailable,
  }, { $push: { members: { user: req.user._id, name: req.user.name, status: 'pending' } } })
  if (!updated.modifiedCount) throw fail(409, 'Cette demande est indisponible ou déjà enregistrée.')
  await notify([table.host], {
    kind: 'seat.requested', link: '/tables/' + table._id,
    text: `${req.user.name} demande une place à ta table ${table.game.name}.`,
  }, req.user._id)
  res.sendStatus(204)
}

async function invite(req, res) {
  const table = await getTable(req)
  if (!equal(table.host, req.user._id) || table.visibility !== 'private') throw missing()
  const { user: target } = input(Joi.object({ user: id.required() }), req.body)
  const invited = await User.findById(target).lean()
  if (!invited) throw missing()
  const updated = await Table.updateOne({
    _id: table._id, starts: { $gt: new Date() }, 'members.user': { $ne: invited._id },
  }, { $push: { members: { user: invited._id, name: invited.name, status: 'invited' } } })
  if (!updated.modifiedCount) throw fail(409, 'Cette invitation est indisponible ou déjà envoyée.')
  await notify([invited._id], {
    kind: 'table.invited', link: '/tables/' + table._id,
    text: `${req.user.name} t’invite à sa table privée ${table.game.name}.`,
  }, req.user._id)
  res.sendStatus(204)
}

async function reply(req, res) {
  const table = await getTable(req)
  const { user, accept } = input(Joi.object({ user: id, accept: Joi.boolean().required() }), req.body)
  const hostReply = Boolean(user) && table.visibility === 'open' && equal(table.host, req.user._id)
  const inviteReply = !user && table.visibility === 'private'
  if (!hostReply && !inviteReply) throw missing()
  const target = hostReply ? new mongoose.Types.ObjectId(user) : req.user._id
  const previous = hostReply ? 'pending' : 'invited'
  const filter = {
    _id: table._id, starts: { $gt: new Date() }, members: { $elemMatch: { user: target, status: previous } },
  }
  if (accept) filter.$expr = roomAvailable
  const updated = await Table.updateOne(filter, { $set: { 'members.$.status': accept ? 'accepted' : 'declined' } })
  if (!updated.modifiedCount) throw fail(409, 'La table est complète ou cette réponse a déjà été traitée.')
  const answer = accept ? 'accepté' : 'décliné'
  await notify([hostReply ? target : table.host], hostReply ? {
    kind: accept ? 'seat.accepted' : 'seat.declined', link: '/tables/' + table._id,
    text: accept ? `Ta place à la table ${table.game.name} est réservée.` : `Ta demande pour la table ${table.game.name} n’a pas été retenue.`,
  } : {
    kind: accept ? 'invite.accepted' : 'invite.declined', link: '/tables/' + table._id,
    text: `${req.user.name} a ${answer} ton invitation à la table ${table.game.name}.`,
  }, req.user._id)
  res.sendStatus(204)
}

module.exports = { list, cities, create, detail, requestSeat, invite, reply }
