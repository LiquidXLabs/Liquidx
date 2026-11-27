# Reviewer guide (no coding needed)

This guide lets you check Liquidx SOW 1 with a web browser only. You do not need to read or run any code.

Everything runs on **test networks** (Stellar Testnet and Solana Devnet). The money has no real value, and nothing you do here can cost you anything.

**Start with the [narrated demo video](https://drive.google.com/file/d/1gi5AclaD2aVkh_cSt81nthOkcI1iPFS3/view?usp=sharing)**, which walks through the full loop. Then check it yourself in one of two ways, or both:

| | What you do | Time | What you need |
| --- | --- | --- | --- |
| **A. Check the evidence** | Click links and look at public transaction records | 5–10 min | A browser |
| **B. Try the app yourself** | Fund a test account, then send money to a partner on another chain | 10 min | A browser and the free Freighter wallet extension |

---

## What Liquidx does, in one minute

Payment platforms pay their customers through partners on many blockchains. Each partner must be **funded in advance** on its own chain. Moving money there today takes 30 minutes to 2 days, so platforms keep extra money sitting idle everywhere.

With Liquidx, the platform keeps **one balance** on Stellar. When a partner on another chain (here, Solana) needs money, Liquidx **pays the partner right away from its own money** on that chain, and then takes the same amount, plus a small fee, from the platform's Stellar balance.

Two promises make this safe:

1. **Locked before paid.** The platform's money is locked on Stellar before Liquidx pays anything.
2. **Paid exactly once.** The same payment order can never be paid twice.

---

## A. Check the evidence (no install)

Each row below is one goal of SOW 1. Click the link and check what the last column says. The links open **Stellar Expert** (for Stellar) or **Solana Explorer** (for Solana), which are public record viewers that nobody can edit.

### The full journey of one payment

| # | SOW 1 goal | Open this | What you should see |
| --- | --- | --- | --- |
| 1 | The client deposits USDC into the Liquidx vault on Stellar | [Deposit](https://stellar.expert/explorer/testnet/tx/f5f3c86077ee0ba4b0dc52fb3d1b804361e297ef119be44606f22267c8980936) | A successful transaction that calls `deposit` and moves USDC into the vault |
| 2–3 | The client signs a payment order, and the money is **locked** on Stellar first | [Lock (reserve)](https://stellar.expert/explorer/testnet/tx/39fb293b5246c303af39d40f20b3898dc880106857c2fa4d731a0660e8a5a7c8) | A successful `reserve` call. Its time is **earlier** than the Solana payment in the next row |
| 4 | The partner on Solana is paid from Liquidx's own money | [Payment on Solana](https://explorer.solana.com/tx/4jssusY2Gf93i66MvrSAa4jGscsihRZjGpDgmLXzA92j8me4M8W8ZpSMnKUp5groVsDuN6cvFSe1hAMuo22X999V?cluster=devnet) | Result **Success**, and a USDC transfer to the partner's account |
| 5 | The client's Stellar balance is charged, and the money plus fee goes to the Liquidx treasury | [Settle](https://stellar.expert/explorer/testnet/tx/4743190d45a5e9fee39cddf3b6719091990ab96a4b3cc684af4e9da62d5b2416) | A successful `settle` call that moves USDC from the vault to the treasury |
| 6 | The same order **cannot be paid twice** | [Second payment attempt](https://explorer.solana.com/tx/uCLwLhDjZqjAS5u4M9BLe4XNGctbbPWqQGfenNKYgRrdiBgW8FmZHU6GNyEW7gaMQcep2gSj7uGDjiHpW2Xdtm6?cluster=devnet) | Result **Error**. The log says the account is **already in use**: the receipt for this order already exists, so Solana refuses to pay again |

### Safety checks: these are supposed to fail

A failed transaction here is **good news**. It shows the system refused something it must never allow.

| What was tried | Open this | What you should see |
| --- | --- | --- |
| Lock more money than the client has | [Rejected lock](https://stellar.expert/explorer/testnet/tx/0a3f7de62926ea6749e08683710a7afdb05541789f48a20fef26925d0cc2c658) | The transaction **failed**. The vault refused because the balance was too low |
| Withdraw immediately, without waiting the required 15 minutes | [Rejected withdrawal](https://stellar.expert/explorer/testnet/tx/4873185bad35d0c095b1085f5acc44fad153f0898842573ca85ef4cb5dfd00f4) | The transaction **failed**. Withdrawals are locked for 15 minutes so a client cannot pull money out while a payment is in progress |

### Expired orders return the money

If an order is locked but never paid before its deadline, the money goes back to the client.

| Step | Open this | What you should see |
| --- | --- | --- |
| A short-lived order is locked | [Lock](https://stellar.expert/explorer/testnet/tx/0cfa22885ab88b24ecd971699625c226df34abc082faccfc93a23e4988f8a902) | A successful `reserve` call |
| After the deadline, it is released | [Release](https://stellar.expert/explorer/testnet/tx/e92e89f75ce44ccea30ad2ef3cab19e776e72ff657438eebf76be9fde1a0ea3f) | A successful `release` call, right after the deadline |

### The deployed contracts

- Liquidx vault on Stellar: [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCUV52TPD2EM4X5ELA3LDFD5S22H7EXAY3Q2G3SHJXX3PVHIGRBUO6RK). The history tab lists every deposit, lock and settlement.
- Liquidx payment program on Solana: [Solana Explorer](https://explorer.solana.com/address/JAjkNqPZL7zdgYAz4yejiopPXZuuxehn9nEhbzHg4ai5?cluster=devnet)
- Liquidx's money on Solana (inventory): [Solana Explorer](https://explorer.solana.com/address/2ytGDMEGjvs85ppQVsb6to47KmDZjXbHV84mKTNifTvh?cluster=devnet)

All of these links are also listed in [deployments.md](../deployments.md).

---

## B. Try the app yourself

Live demo app: **https://liquidxweb-production.up.railway.app/app**

You will play the role of a payment platform: fund your one balance on Stellar, then top up a partner on Solana.

### Step 1. Install the Freighter wallet (3 minutes)

1. Install **Freighter** from [freighter.app](https://www.freighter.app/). It works in Chrome, Brave, Firefox and Edge.
2. Create a new wallet and save the recovery phrase. This wallet is only for testing.
3. In Freighter, open the network menu and choose **Test Net**.

### Step 2. Connect and activate your account (2–3 minutes)

1. Open the [demo app](https://liquidxweb-production.up.railway.app/app) and click **Connect Freighter**. Approve in the Freighter window.
2. Click **Activate account**. The button shows what it is doing, and Freighter asks you to approve twice:

| On the button | What happens | You do |
| --- | --- | --- |
| Adding test XLM… | Your account receives free test XLM, used to pay network fees | Nothing |
| Approve USDC in your wallet… | Your account is allowed to hold USDC | Approve in Freighter |
| Sign to create your key… | Creates the key that signs your payment orders | Approve the message in Freighter |
| Sending you test USDC… | Liquidx sends you 2 test USDC | Nothing |

3. The **Add funds** window opens. Click **Deposit to vault** and approve in Freighter. This moves your test USDC into your one Liquidx balance.

When the deposit finishes, the big number at the top shows your **available balance**, and the setup list is replaced by your statistics.

If the setup list shows a **Faucet ↗** button instead of "2 test USDC from Liquidx", get test USDC from Circle: click **Faucet ↗** (it copies your address), choose **USDC** and **Stellar Testnet**, paste your address and request funds. Then click **Deposit**.

### Step 3. Top up a partner on Solana (1 minute)

1. Under **Payout partners**, click **Top up** on *Northwind Payouts*.
2. Choose **$0.5**. The summary shows what the partner receives, the 0.01 USDC fee, and the total taken from your balance.
3. Click **Send 0.5 USDC**.

A progress window shows each step as it happens:

| Step on screen | What it means |
| --- | --- |
| Approved by you | Your payment order is signed |
| Funds locked from your balance | The vault on Stellar locked your money. Nothing is paid before this |
| Delivered to Northwind Payouts | Liquidx paid the partner on Solana from its own money |
| Settled | The locked amount moved to the Liquidx treasury on Stellar |

It usually takes **30 seconds to 1 minute**, depending on the test networks. You can close the window at any time: the payment continues, and the line from your balance to the partner lights up while money is moving.

### Step 4. Check the result

- Your **available balance** went down by 0.51 (0.5 plus the 0.01 fee).
- Northwind's **Partner balance** went up by 0.5.
- In **Activity**, the new row says **Completed**. Click **Solana ↗** to see the payment on Solana, and **Stellar ↗** to see the settlement on Stellar.

### Step 5 (optional). Withdraw

1. Click **Withdraw**, enter an amount, and click **Request withdrawal**. Approve in Freighter.
2. A 15-minute countdown starts. This delay is on purpose: a payment order lives at most 10 minutes, so you can never take your money out while a payment is still in progress.
3. After 15 minutes, click **Withdraw** again, then **Withdraw to wallet**. The USDC returns to your Freighter wallet.

### Optional: pay your own Solana wallet

If you have a Solana wallet such as Phantom, click **Add partner**, give it a name and paste your Solana address. Top it up and you will see the USDC arrive in your own wallet on Solana Devnet.

---

## If something looks wrong

| What you see | What to do |
| --- | --- |
| "Install Freighter ↗" instead of "Connect Freighter" | Install the Freighter extension, then reload the page |
| Freighter says the network is wrong | In Freighter, switch the network to **Test Net** |
| The balance shows a grey bar for a few seconds | The test network is slow to answer. Wait a moment |
| The badge at the top says "Service offline" | The service is restarting. Try again in a minute |
| Activation stopped halfway | Click **Activate account** again. It skips the steps that are already done |
| "You already have an intent in flight" | Wait for the current one to finish in **Activity** |
| A top-up takes more than a minute | The test networks are slow. If an order cannot be paid before its 5-minute deadline, it is cancelled and the money returns to your balance |
| "Developer options" link | For developers only. You can ignore it |

---

## Words used in the app

| Word | Meaning |
| --- | --- |
| **Vault** | The Liquidx contract on Stellar that holds your one balance |
| **Available balance** | Money you can use for top-ups or withdraw |
| **In transit** | Money locked for a payment that is in progress |
| **Partner** | A payout provider on another chain that you fund |
| **Top up** | Send money to a partner on another chain |
| **Treasury** | Liquidx's account on Stellar, which receives the money back plus the fee |
| **Testnet / Devnet** | Practice versions of Stellar and Solana. The money has no real value |
| **Freighter** | A free browser wallet for Stellar |
