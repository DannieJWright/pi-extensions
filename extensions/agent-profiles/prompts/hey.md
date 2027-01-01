---
description: Assume an agent profile role and execute a task (or standby)
argument-hint: "<name|role> [task]"
---
Use the `agent_profile_get` tool with name or role "${1:-holly}" to assume the agent profile. Load all assigned skills as instructed in the profile. If a task was provided, execute it in that role. Otherwise, announce that you're ready and wait for the user's next input.
<task>${@:2}</task>
