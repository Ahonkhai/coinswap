// [FBP] fbp-backend · Independent TON mnemonic and a deploy-only mainnet V4R2 signer.
import { WalletContractV4, external } from '@ton/ton';
import { mnemonicNew, mnemonicToPrivateKey, mnemonicValidate } from '@ton/crypto';

const contractFor = (publicKey) => WalletContractV4.create({ workchain: 0, publicKey });
const friendly = (wallet) => wallet.address.toString({ bounceable: false, testOnly: false });
export async function newGramWallet() {
  const words = await mnemonicNew(24);
  const keys = await mnemonicToPrivateKey(words);
  try {
    return { version: 'V4R2', address: friendly(contractFor(keys.publicKey)), mnemonic: words.join(' ') };
  } finally {
    keys.secretKey.fill(0);
  }
}

export async function openGramWallet(record) {
  const words = record.mnemonic.split(' ');
  if (record.version !== 'V4R2' || words.length !== 24 || !(await mnemonicValidate(words)))
    throw new Error('Invalid GRAM recovery record');
  const keys = await mnemonicToPrivateKey(words);
  try {
    const contract = contractFor(keys.publicKey);
    if (friendly(contract) !== record.address) throw new Error('GRAM wallet address mismatch');
    return {
      address: record.address,
      contract,
      deployMessage() {
        const body = contract.createTransfer({ seqno: 0, messages: [], secretKey: keys.secretKey });
        return external({ to: contract.address, init: contract.init, body });
      },
      close: () => keys.secretKey.fill(0),
    };
  } catch (error) {
    keys.secretKey.fill(0);
    throw error;
  }
}
