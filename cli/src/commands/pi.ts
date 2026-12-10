import chalk from 'chalk'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { initializeToken } from '@/ui/tokenInit'
import { maybeAutoStartServer } from '@/utils/autoStartServer'
import type { CommandDefinition } from './types'
import { Flavors } from '@hapi/protocol/modes'
import { parseRemoteAgentCommandOptions } from './agentCommandOptions'
import type { PiBackend } from '@/agent/agentLaunchCommand'

function rpcCommand(backend: PiBackend): CommandDefinition {
    return {
        name: backend,
        requiresRuntimeAssets: false,
        run: async ({ commandArgs }) => {
            try {
                // Neither RPC wrapper exposes a HAPI permission mode.
                const options = parseRemoteAgentCommandOptions(
                    commandArgs,
                    Flavors[backend],
                    backend === 'omp' ? { startingModes: ['remote'], allowServiceTier: true } : {}
                )

                await initializeToken()
                await maybeAutoStartServer()
                await authAndSetupMachineIfNeeded()

                const { runPi } = await import('@/pi/runPi')
                await runPi({ ...options, backend })
            } catch (error) {
                console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
                if (process.env.DEBUG) {
                    console.error(error)
                }
                process.exit(1)
            }
        }
    }
}

export const piCommand = rpcCommand('pi')
export const ompCommand = rpcCommand('omp')
