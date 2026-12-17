"use client";

import { useEffect, useState, type FormEvent } from "react";
import { formatAssetQuantity, type ChargingAsset } from "charging-app-api/core";
import styles from "./WalletPanel.module.css";

export type WalletNodeConnection = {
  rpcUrl: string | null;
  connection: "not-configured" | "checking" | "connected" | "unreachable";
  publicKey: string | null;
  message: string | null;
};

export type WalletPanelProps = {
  accountLabel: string;
  integrationMode: "simulated" | "node";
  assets: readonly ChargingAsset[];
  balances: Record<string, bigint> | null;
  fundingPresets: Record<string, readonly number[]>;
  onFund: (asset: ChargingAsset, wholeUnits: number) => void;
  walletNode: WalletNodeConnection;
  onSaveNodeRpcUrl: (nodeRpcUrl: string) => Promise<void>;
};

function shortenPublicKey(publicKey: string): string {
  return `${publicKey.slice(0, 8)}…${publicKey.slice(-6)}`;
}

function describeNodeConnection(walletNode: WalletNodeConnection): string {
  switch (walletNode.connection) {
    case "not-configured":
      return "No Fiber node connected yet";
    case "checking":
      return "Connecting…";
    case "connected":
      return `Connected${walletNode.publicKey ? ` · ${shortenPublicKey(walletNode.publicKey)}` : ""}`;
    case "unreachable":
      return walletNode.message ?? "The node could not be reached";
  }
}

function SimulatedFunding(props: Pick<WalletPanelProps, "assets" | "balances" | "fundingPresets" | "onFund">) {
  const { assets, balances, fundingPresets, onFund } = props;
  return (
    <div className={styles.assets}>
      {assets.map((asset) => (
        <div key={asset.id} className={styles.asset} role="group" aria-label={`${asset.displayName} wallet`}>
          <div className={styles.balance}>
            <span>{asset.displayName}</span>
            <strong>{balances ? formatAssetQuantity(balances[asset.id] ?? 0n, asset) : "—"}</strong>
          </div>
          <div className={styles.presets}>
            {(fundingPresets[asset.id] ?? []).map((wholeUnits) => (
              <button key={wholeUnits} type="button" onClick={() => onFund(asset, wholeUnits)}>
                Add {wholeUnits} {asset.displayName}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function OwnNodeConnection(props: Pick<WalletPanelProps, "walletNode" | "onSaveNodeRpcUrl">) {
  const { walletNode, onSaveNodeRpcUrl } = props;
  const [rpcUrl, setRpcUrl] = useState(walletNode.rpcUrl ?? "");
  useEffect(() => setRpcUrl(walletNode.rpcUrl ?? ""), [walletNode.rpcUrl]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSaveNodeRpcUrl(rpcUrl);
  }

  return (
    <form className={styles.nodeForm} onSubmit={submit}>
      <label>
        Fiber node RPC URL
        <input type="url" value={rpcUrl} placeholder="http://127.0.0.1:8237"
          onChange={(event) => setRpcUrl(event.target.value)} />
      </label>
      <button type="submit" disabled={walletNode.connection === "checking"}>Save and connect</button>
      <p className={styles.nodeStatus} data-connection={walletNode.connection}>
        {describeNodeConnection(walletNode)}
      </p>
    </form>
  );
}

export function WalletPanel(props: WalletPanelProps) {
  const { accountLabel, integrationMode } = props;
  return (
    <section className={styles.wallet} aria-label="Wallet">
      <header className={styles.header}>
        <h2>Wallet</h2>
        <span className={styles.badge}>{integrationMode === "simulated" ? "Simulated funds" : "Your Fiber node"}</span>
      </header>
      <p className={styles.caption}>
        {integrationMode === "simulated"
          ? `Charging channels are funded from this wallet. Whatever is unused returns to it when the channel closes. Account ${accountLabel}.`
          : `Funds stay on your own Fiber node. Fund it with CKB or an accepted stablecoin, then connect it here. Account ${accountLabel}.`}
      </p>
      {integrationMode === "simulated" ? (
        <SimulatedFunding
          assets={props.assets}
          balances={props.balances}
          fundingPresets={props.fundingPresets}
          onFund={props.onFund}
        />
      ) : (
        <OwnNodeConnection walletNode={props.walletNode} onSaveNodeRpcUrl={props.onSaveNodeRpcUrl} />
      )}
    </section>
  );
}
