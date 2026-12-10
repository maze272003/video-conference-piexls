import { Component, type ReactNode } from "react";
import { t } from "../i18n";

/** Catches render errors in the React UI region only. The Pixi canvas host is a DOM
 *  sibling outside this boundary (invariant 7: animation stays out of React), so a
 *  dialog crash can never unmount the running world. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { err: Error | null }> {
	state = { err: null as Error | null };
	static getDerivedStateFromError(err: Error) { return { err }; }
	componentDidCatch(err: Error) { console.error("ui region crashed:", err); }
	render() {
		if (!this.state.err) return this.props.children;
		return (
			<div className="error-boundary" role="alert">
				<p>{t("err.boundary")}</p>
				<p>
					<button className="btn" onClick={() => this.setState({ err: null })}>{t("err.dismiss")}</button>{" "}
					<button className="btn primary" onClick={() => location.reload()}>{t("err.reload")}</button>
				</p>
			</div>
		);
	}
}
