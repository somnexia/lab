const { Order } = require('../models');
const {
  prepareOrderCreatePayload,
  assertCanAccessOrder,
  sanitizeOrderUpdatePayload,
  scopeOrdersWhere,
} = require('../utils/orderScope');

function notFound(message) {
  const err = new Error(message);
  err.code = 'NOT_FOUND';
  err.status = 404;
  return err;
}

/** Создать заказ — свой employee_id + research_id в scope актора */
const createOrder = async (data, user) => {
  try {
    const payload = await prepareOrderCreatePayload(user, data);
    return await Order.create(payload);
  } catch (error) {
    console.error('Ошибка при создании заказа:', error);
    throw error;
  }
};

/**
 * Список заказов для admin-роута.
 * system_admin — все; lab_admin — только заказы сотрудников своей lab.
 */
const getAllOrders = async (user) => {
  try {
    const where = await scopeOrdersWhere(user, {});
    return await Order.findAll({ where, order: [['id', 'DESC']] });
  } catch (error) {
    console.error('Ошибка при получении заказов:', error);
    throw error;
  }
};

/** Один заказ — свой, lab_admin своей lab, или system_admin */
const getOrderById = async (id, user) => {
  try {
    const order = await Order.findByPk(id);
    if (!order) {
      throw notFound(`Заказ с id ${id} не найден`);
    }
    await assertCanAccessOrder(user, order);
    return order;
  } catch (error) {
    console.error('Ошибка при получении заказа:', error);
    throw error;
  }
};

/** Обновить — свой / lab своей lab / system_admin; employee_id из body выкидываем */
const updateOrder = async (id, data, user) => {
  try {
    const order = await Order.findByPk(id);
    if (!order) {
      throw notFound(`Заказ с id ${id} не найден`);
    }
    await assertCanAccessOrder(user, order);
    const payload = sanitizeOrderUpdatePayload(data);
    await order.update(payload);
    return order;
  } catch (error) {
    console.error('Ошибка при обновлении заказа:', error);
    throw error;
  }
};

/**
 * Удаление — admin-роут + tenant:
 * lab_admin не удаляет заказы чужой lab.
 */
const deleteOrder = async (id, user) => {
  try {
    const order = await Order.findByPk(id);
    if (!order) {
      throw notFound(`Заказ с id ${id} не найден`);
    }
    await assertCanAccessOrder(user, order);
    await order.destroy();
    return { message: `Заказ с id ${id} удален` };
  } catch (error) {
    console.error('Ошибка при удалении заказа:', error);
    throw error;
  }
};

/** Активные заказы — тот же lab-scope, что и список */
const getActiveOrderCount = async (user) => {
  try {
    const where = await scopeOrdersWhere(user, { status: 'active' });
    return await Order.count({ where });
  } catch (error) {
    throw new Error('Ошибка при подсчете активных заказов: ' + error.message);
  }
};

module.exports = {
  createOrder,
  getAllOrders,
  getOrderById,
  updateOrder,
  deleteOrder,
  getActiveOrderCount,
};
