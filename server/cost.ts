/** 无数据库副作用的成本回放，交易接口与历史校准共用。cost 始终为人民币/股。 */
export interface CostTransaction {
  type: string;
  quantity: number;
  price: number;
  amount_cny: number;
  fx_rate: number;
}

export function replayCost(opening: { cost: number; quantity: number }, transactions: CostTransaction[], isHK: boolean) {
  let { cost, quantity } = opening;
  for (const tx of transactions) {
    if (tx.type === 'buy') {
      const newQty = quantity + tx.quantity;
      const amount = isHK
        ? tx.amount_cny > 0 ? tx.amount_cny : tx.price * tx.quantity * (tx.fx_rate || 1)
        : tx.price * tx.quantity;
      cost = newQty > 0 ? (cost * quantity + amount) / newQty : cost;
      quantity = newQty;
    } else if (tx.type === 'sell') {
      quantity = Math.max(0, quantity - tx.quantity);
    } else if (tx.type === 'dividend') {
      cost = quantity > 0 ? Math.max(0, (cost * quantity - (tx.amount_cny || 0)) / quantity) : cost;
    }
  }
  return { cost, quantity };
}
