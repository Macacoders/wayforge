import { errorMessage } from '../lib/errors.js'
import { upgrade } from '../lib/upgrade.js'

const INSTALLER_GUIDE_URL =
	'https://github.com/Macacoders/wayforge/blob/develop/docs/security/installer-trust.md'

export interface UpgradeCommandOptions {
	yes?: boolean
}

export async function upgradeCommand(
	options: UpgradeCommandOptions,
): Promise<void> {
	try {
		await upgrade({ yes: options.yes })
	} catch (error) {
		console.error(`error: upgrade failed: ${errorMessage(error)}`)
		console.error(
			'The upgrade did not complete; the existing install was left in place where possible.',
		)
		console.error(
			'If the install needs repair, download, verify, and run the one-shot installer:',
		)
		console.error(`  ${INSTALLER_GUIDE_URL}`)
		process.exit(1)
	}
}
