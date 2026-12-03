/**
 * Владелец заказа = Employee, привязанный к req.user (user.employee_id).
 * В таблице orders нет user_id — есть employee_id.
 *
 * system_admin — все заказы.
 * lab_admin — только заказы сотрудников своей lab (Employee.lab_id).
 * Остальные — только свой employee_id.
 */
'use strict';

const { Op } = require('sequelize');
const { hasRole, CAN_ACCESS_ADMIN_UI, isSystemAdmin } = require('../config/roles');
const { resolveActorLabId, skipLabScope } = require('./labScope');

function forbidden(message = 'Недостаточно прав для доступа к чужому заказу', code = 'FORBIDDEN') {
  const err = new Error(message);
  err.code = code;
  err.status = 403;
  return err;
}

function actorEmployeeId(user) {
  if (!user || user.employee_id === undefined || user.employee_id === null) {
    return null;
  }
  return Number(user.employee_id);
}

function isOrderAdmin(user) {
  return hasRole(user, CAN_ACCESS_ADMIN_UI);
}

/**
 * employee_id сотрудников лаборатории (для фильтра заказов).
 * [] если lab не задана или сотрудников нет.
 */
async function listEmployeeIdsForLab(labId) {
  if (labId == null) return [];
  const { Employee } = require('../models');
  const rows = await Employee.findAll({
    where: { lab_id: Number(labId) },
    attributes: ['id'],
    raw: true,
  });
  return rows.map((r) => Number(r.id)).filter(Boolean);
}

/**
 * WHERE для списка/count заказов.
 * system_admin — без фильтра; lab_admin — employee_id IN (своя lab);
 * иначе — только свой employee_id (на случай вызова не с admin-роута).
 */
async function scopeOrdersWhere(user, where = {}) {
  const next = { ...where };

  if (skipLabScope(user) || isSystemAdmin(user)) {
    return next;
  }

  if (isOrderAdmin(user)) {
    const labId = resolveActorLabId(user);
    if (labId == null) {
      next.id = -1;
      return next;
    }
    const employeeIds = await listEmployeeIdsForLab(labId);
    next.employee_id = { [Op.in]: employeeIds.length ? employeeIds : [-1] };
    return next;
  }

  const actorEmp = actorEmployeeId(user);
  next.employee_id = actorEmp != null ? actorEmp : -1;
  return next;
}

/**
 * Заказ принадлежит lab актора? (через Employee.lab_id владельца заказа)
 */
async function orderBelongsToActorLab(user, order) {
  if (!order) return false;
  if (skipLabScope(user) || isSystemAdmin(user)) return true;

  const labId = resolveActorLabId(user);
  if (labId == null) return false;

  const { Employee } = require('../models');
  const employee = await Employee.findByPk(Number(order.employee_id), {
    attributes: ['id', 'lab_id'],
  });
  if (!employee || employee.lab_id == null) return false;
  return Number(employee.lab_id) === Number(labId);
}

/**
 * employee_id для создания заказа — только из req.user.
 * Чужой employee_id в body → 403.
 * Нет employee_id у актора → 403 LAB_REQUIRED.
 */
function resolveOwnOrderEmployeeId(user, requestedEmployeeId) {
  const actorEmp = actorEmployeeId(user);
  if (actorEmp == null) {
    throw forbidden(
      'Учётная запись не привязана к сотруднику — нельзя оформить заказ',
      'LAB_REQUIRED'
    );
  }

  if (
    requestedEmployeeId === undefined ||
    requestedEmployeeId === null ||
    requestedEmployeeId === ''
  ) {
    return actorEmp;
  }

  const requested = Number(requestedEmployeeId);
  if (!Number.isFinite(requested) || requested !== actorEmp) {
    throw forbidden('Нельзя создать заказ от имени другого сотрудника');
  }

  return actorEmp;
}

/**
 * Research должен существовать и быть в scope актора
 * (owning lab или член команды). Иначе заказ на чужой проект.
 */
async function assertOrderResearchAccess(user, researchId) {
  if (researchId == null || researchId === '') {
    throw forbidden('research_id обязателен', 'VALIDATION');
  }
  const rid = Number(researchId);
  if (!Number.isInteger(rid) || rid <= 0) {
    throw forbidden('research_id должен быть положительным целым', 'VALIDATION');
  }

  const { Research } = require('../models');
  const research = await Research.findByPk(rid, {
    attributes: ['id', 'laboratory_id'],
  });
  if (!research) {
    const err = new Error(`Исследование с id ${rid} не найдено`);
    err.code = 'NOT_FOUND';
    err.status = 404;
    throw err;
  }

  if (skipLabScope(user) || isSystemAdmin(user)) {
    return rid;
  }

  const { researchBelongsToActorScope } = require('./researchScope');
  const ok = await researchBelongsToActorScope(user, rid);
  if (!ok) {
    throw forbidden(
      'Нельзя оформить заказ на исследование вне вашей лаборатории или команды'
    );
  }
  return rid;
}

/**
 * Payload создания: свой employee_id + research_id в scope.
 */
async function prepareOrderCreatePayload(user, data = {}) {
  const employee_id = resolveOwnOrderEmployeeId(user, data.employee_id);
  const research_id = await assertOrderResearchAccess(
    user,
    data.research_id ?? data.researchId
  );
  return {
    ...data,
    employee_id,
    research_id,
  };
}

/**
 * Просмотр/правка/удаление заказа по id.
 * Свой employee_id; lab_admin — только заказы своей lab; system_admin — любой.
 */
async function assertCanAccessOrder(user, order) {
  if (!user) {
    throw forbidden('Требуется авторизация', 'AUTH_REQUIRED');
  }
  if (!order) {
    const err = new Error('Заказ не найден');
    err.code = 'NOT_FOUND';
    err.status = 404;
    throw err;
  }

  if (skipLabScope(user) || isSystemAdmin(user)) {
    return;
  }

  if (isOrderAdmin(user)) {
    const ok = await orderBelongsToActorLab(user, order);
    if (!ok) {
      throw forbidden('Заказ относится к чужой лаборатории');
    }
    return;
  }

  const actorEmp = actorEmployeeId(user);
  if (actorEmp == null || Number(order.employee_id) !== actorEmp) {
    throw forbidden();
  }
}

/** PUT — нельзя сменить владельца/id через body */
function sanitizeOrderUpdatePayload(data = {}) {
  const payload = { ...data };
  delete payload.employee_id;
  delete payload.id;
  return payload;
}

module.exports = {
  actorEmployeeId,
  isOrderAdmin,
  listEmployeeIdsForLab,
  scopeOrdersWhere,
  orderBelongsToActorLab,
  resolveOwnOrderEmployeeId,
  assertOrderResearchAccess,
  prepareOrderCreatePayload,
  assertCanAccessOrder,
  sanitizeOrderUpdatePayload,
};
