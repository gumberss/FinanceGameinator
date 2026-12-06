import { useState } from 'react';
import { ArrowRightLeft, Check, CreditCard, KeyRound, Send } from 'lucide-react';
import type { TranslationKey } from './i18n';
import { PropertyFinance } from './PropertyFinance';

type CardInstance = { instanceId: string; cardId: string; ownerId: string };
type Player = { id: string; name: string; balance: number; active: boolean };
type Property = { id: string; name: string; price: number; ownerId?: string; houses: number; mortgaged: boolean };
type PendingOffer = { id: string; cardInstanceId: string; sellerId: string; buyerId: string; amount: number };
type CardPayment = { id: string; cardId?: string; amount: number; recipientName: string };
type Translate = (key: TranslationKey, values?: Record<string, string | number | boolean>) => string;

type Props = {
    code: string; token: string; playerId: string; balance: number; jailed: boolean; cards: CardInstance[];
    players: Player[]; properties: Property[]; pendingOffer: PendingOffer | null; pendingPayment: CardPayment | null; busy: boolean;
    t: Translate; money: (amount: number) => string; onAction: (event: string, payload: Record<string, unknown>) => void;
};

export function SpecialCardsTab({ code, token, playerId, balance, jailed, cards, players, properties, pendingOffer, pendingPayment, busy, t, money, onAction }: Props) {
    const [confirmPayment, setConfirmPayment] = useState(false);
    const [propertyByCard, setPropertyByCard] = useState<Record<string, string>>({});
    const [buyerByCard, setBuyerByCard] = useState<Record<string, string>>({});
    const [priceByCard, setPriceByCard] = useState<Record<string, string>>({});
    const eligibleProperties = properties.filter(property => property.ownerId && property.ownerId !== playerId && property.houses === 0 && property.price <= balance);
    const eligibleBuyers = players.filter(player => player.active && player.id !== playerId);
    const cardTitle = (cardId: string) => t(`card.${cardId}.title` as TranslationKey);
    const cardDescription = (cardId: string) => t(`card.${cardId}.description` as TranslationKey);

    return <section className="asset-panel cards-panel">
        <header className="asset-header"><span className="asset-icon"><CreditCard size={24} /></span><div><div className="eyebrow">{t('cards.title')}</div><h2>{t('cards.subtitle')}</h2></div></header>
        {pendingPayment && <section className="account-section pending-payment"><div className="eyebrow">{t('cards.paymentDue')}</div><h3>{t(`card.${pendingPayment.cardId ?? ''}.title` as TranslationKey)} · {money(pendingPayment.amount)}</h3><p>{t('cards.paymentTo', { recipient: pendingPayment.recipientName })}</p>{balance >= pendingPayment.amount ? confirmPayment ? <div className="action-buttons"><button className="button primary" disabled={busy} onClick={() => { onAction('game:pay', { paymentId: pendingPayment.id }); setConfirmPayment(false); }}>{t('payment.confirm')}</button><button className="button secondary" disabled={busy} onClick={() => setConfirmPayment(false)}>{t('leave.cancel')}</button></div> : <button className="button primary" disabled={busy} onClick={() => setConfirmPayment(true)}>{t('payment.payNow')}</button> : <><p>{t('payment.shortfall', { amount: money(pendingPayment.amount - balance) })}</p><button className="button danger" disabled={busy} onClick={() => onAction('game:declare-bankruptcy', {})}>{t('payment.bankruptcy')}</button></>}</section>}
        {pendingOffer && <section className="account-section card-offer-section"><div className="debt-heading"><h3>{t('cards.pendingOffer')}</h3></div><p>{cardTitle(cards.find(card => card.instanceId === pendingOffer.cardInstanceId)?.cardId ?? '')} · {players.find(player => player.id === pendingOffer.sellerId)?.name} · {money(pendingOffer.amount)}</p>{pendingOffer.buyerId === playerId ? <div className="action-buttons"><button className="button primary" disabled={busy || balance < pendingOffer.amount} onClick={() => onAction('game:respond-special-card-offer', { offerId: pendingOffer.id, accept: true })}><Check size={17} />{t('cards.acceptOffer')}</button><button className="button secondary" disabled={busy} onClick={() => onAction('game:respond-special-card-offer', { offerId: pendingOffer.id, accept: false })}>{t('offer.reject')}</button></div> : pendingOffer.sellerId === playerId ? <p>{t('cards.offerSent')}</p> : <p>{t('cards.offerInProgress')}</p>}</section>}
        {!cards.length ? <p className="empty-assets">{t('cards.empty')}</p> : <div className="special-card-list">{cards.map(card => {
            const propertyId = propertyByCard[card.instanceId] || eligibleProperties[0]?.id || '';
            const selectedProperty = eligibleProperties.find(property => property.id === propertyId);
            const buyerId = buyerByCard[card.instanceId] || eligibleBuyers[0]?.id || '';
            const amount = Number(priceByCard[card.instanceId] ?? 0);
            const isHabeas = card.cardId === 'habeas-corpus';
            return <article className="special-card" key={card.instanceId}>
                <div className="special-card-heading"><span className="special-card-icon">{isHabeas ? <KeyRound size={20} /> : <CreditCard size={20} />}</span><div><span className="eyebrow">{t('cards.special')}</span><h3>{cardTitle(card.cardId)}</h3></div></div>
                <p>{cardDescription(card.cardId)}</p>
                {isHabeas ? <button className="button primary" disabled={busy || !jailed} onClick={() => onAction('game:use-special-card', { instanceId: card.instanceId })}><Check size={17} />{t(jailed ? 'cards.useNow' : 'cards.useInJail')}</button> : <>
                    {eligibleProperties.length ? <>
                        <label htmlFor={`force-property-${card.instanceId}`}>{t('cards.chooseProperty')}</label>
                        <select id={`force-property-${card.instanceId}`} value={selectedProperty?.id ?? ''} onChange={event => setPropertyByCard(current => ({ ...current, [card.instanceId]: event.target.value }))}>
                            {eligibleProperties.map(property => <option key={property.id} value={property.id}>{property.name} · {money(property.price)}{property.mortgaged ? ` · ${t('mortgage.status')}` : ''}</option>)}
                        </select>
                        {selectedProperty && <PropertyFinance code={code} token={token} propertyId={selectedProperty.id} amount={selectedProperty.price} forcePurchase t={t} money={money} busy={busy} onConfirm={() => onAction('game:use-special-card', { instanceId: card.instanceId, propertyId: selectedProperty.id })} />}
                    </> : <p className="account-hint">{t('cards.noEligibleProperty')}</p>}
                </>}
                <div className="card-transfer-form"><div className="eyebrow">{t('cards.transfer')}</div>{eligibleBuyers.length ? <><label htmlFor={`card-buyer-${card.instanceId}`}>{t('cards.buyer')}</label><select id={`card-buyer-${card.instanceId}`} value={buyerId} onChange={event => setBuyerByCard(current => ({ ...current, [card.instanceId]: event.target.value }))}>{eligibleBuyers.map(player => <option key={player.id} value={player.id}>{player.name} · {money(player.balance)}</option>)}</select><label htmlFor={`card-price-${card.instanceId}`}>{t('cards.price')}</label><input id={`card-price-${card.instanceId}`} type="number" min="0" step="1" value={priceByCard[card.instanceId] ?? '0'} onChange={event => setPriceByCard(current => ({ ...current, [card.instanceId]: event.target.value }))} /><button className="button secondary" disabled={busy || !buyerId || !Number.isSafeInteger(amount) || amount < 0 || (eligibleBuyers.find(player => player.id === buyerId)?.balance ?? 0) < amount} onClick={() => onAction('game:offer-special-card', { instanceId: card.instanceId, buyerId, amount })}><Send size={16} />{t('cards.sendOffer')}</button></> : <p className="account-hint">{t('cards.noOtherPlayers')}</p>}</div>
            </article>;
        })}</div>}
    </section>;
}