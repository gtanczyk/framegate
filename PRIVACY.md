# FrameGate privacy policy

FrameGate is a Forge app for Jira and Confluence. It runs on Atlassian Forge and stores its data in Forge hosted storage inside the Atlassian cloud.

## What the app stores

- Verification run records: issue key, git ref, workload settings, measured performance metrics, gate verdict, cost estimate and links to evidence frames.
- App configuration entered by a site admin: billing mode, GPU fleet settings, budgets and gate thresholds.
- Credentials entered by a site admin for Bring Your Own Cloud mode (cloud service account, LLM API key). They are kept in Forge storage and used only to call the services listed below.

The app does not store names, email addresses, Atlassian account IDs or any other personal data.

## What leaves Atlassian

- The plain-language description of a check is sent to the LLM provider configured by the admin (Anthropic) to build an execution plan.
- In Bring Your Own Cloud mode the app calls the Google Cloud Compute Engine API in the admin's own project to start and delete the GPU virtual machine. The runner clones the repository ref under test onto that machine.
- In Evaluation Sandbox mode no cloud resources are created.

No data is sold or shared with any other party. There is no analytics or tracking.

## Removal

Uninstalling the app removes its Forge storage. Evidence kept in the admin's own cloud project is controlled by that project.

## Contact

Questions and requests: https://github.com/gtanczyk/framegate/issues
