"use strict";
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
Object.defineProperty(exports, "__esModule", { value: true });
exports.CopilotClient = void 0;
/**
 * Copilot CLI SDK Client - Main entry point for the Copilot SDK.
 *
 * This module provides the {@link CopilotClient} class, which manages the connection
 * to the Copilot CLI server and provides session management capabilities.
 *
 * @module client
 */
const node_child_process_1 = require("node:child_process");
const node_net_1 = require("node:net");
const node_js_1 = require("vscode-jsonrpc/node.js");
const sdkProtocolVersion_js_1 = require("./sdkProtocolVersion.js");
const session_js_1 = require("./session.js");
/**
 * Check if value is a Zod schema (has toJSONSchema method)
 */
function isZodSchema(value) {
    return (value != null &&
        typeof value === "object" &&
        "toJSONSchema" in value &&
        typeof value.toJSONSchema === "function");
}
/**
 * Convert tool parameters to JSON schema format for sending to CLI
 */
function toJsonSchema(parameters) {
    if (!parameters)
        return undefined;
    if (isZodSchema(parameters)) {
        return parameters.toJSONSchema();
    }
    return parameters;
}
/**
 * Main client for interacting with the Copilot CLI.
 *
 * The CopilotClient manages the connection to the Copilot CLI server and provides
 * methods to create and manage conversation sessions. It can either spawn a CLI
 * server process or connect to an existing server.
 *
 * @example
 * ```typescript
 * import { CopilotClient } from "@github/copilot-sdk";
 *
 * // Create a client with default options (spawns CLI server)
 * const client = new CopilotClient();
 *
 * // Or connect to an existing server
 * const client = new CopilotClient({ cliUrl: "localhost:3000" });
 *
 * // Create a session
 * const session = await client.createSession({ model: "gpt-4" });
 *
 * // Send messages and handle responses
 * session.on((event) => {
 *   if (event.type === "assistant.message") {
 *     console.log(event.data.content);
 *   }
 * });
 * await session.send({ prompt: "Hello!" });
 *
 * // Clean up
 * await session.destroy();
 * await client.stop();
 * ```
 */
class CopilotClient {
    cliProcess = null;
    connection = null;
    socket = null;
    actualPort = null;
    actualHost = "localhost";
    state = "disconnected";
    sessions = new Map();
    options;
    isExternalServer = false;
    forceStopping = false;
    modelsCache = null;
    modelsCacheLock = Promise.resolve();
    /**
     * Creates a new CopilotClient instance.
     *
     * @param options - Configuration options for the client
     * @throws Error if mutually exclusive options are provided (e.g., cliUrl with useStdio or cliPath)
     *
     * @example
     * ```typescript
     * // Default options - spawns CLI server using stdio
     * const client = new CopilotClient();
     *
     * // Connect to an existing server
     * const client = new CopilotClient({ cliUrl: "localhost:3000" });
     *
     * // Custom CLI path with specific log level
     * const client = new CopilotClient({
     *   cliPath: "/usr/local/bin/copilot",
     *   logLevel: "debug"
     * });
     * ```
     */
    constructor(options = {}) {
        // Validate mutually exclusive options
        if (options.cliUrl && (options.useStdio === true || options.cliPath)) {
            throw new Error("cliUrl is mutually exclusive with useStdio and cliPath");
        }
        // Validate auth options with external server
        if (options.cliUrl && (options.githubToken || options.useLoggedInUser !== undefined)) {
            throw new Error("githubToken and useLoggedInUser cannot be used with cliUrl (external server manages its own auth)");
        }
        // Parse cliUrl if provided
        if (options.cliUrl) {
            const { host, port } = this.parseCliUrl(options.cliUrl);
            this.actualHost = host;
            this.actualPort = port;
            this.isExternalServer = true;
        }
        this.options = {
            cliPath: options.cliPath || "copilot",
            cliArgs: options.cliArgs ?? [],
            cwd: options.cwd ?? process.cwd(),
            port: options.port || 0,
            useStdio: options.cliUrl ? false : (options.useStdio ?? true), // Default to stdio unless cliUrl is provided
            cliUrl: options.cliUrl,
            logLevel: options.logLevel || "debug",
            autoStart: options.autoStart ?? true,
            autoRestart: options.autoRestart ?? true,
            env: options.env ?? process.env,
            githubToken: options.githubToken,
            // Default useLoggedInUser to false when githubToken is provided, otherwise true
            useLoggedInUser: options.useLoggedInUser ?? (options.githubToken ? false : true),
        };
    }
    /**
     * Parse CLI URL into host and port
     * Supports formats: "host:port", "http://host:port", "https://host:port", or just "port"
     */
    parseCliUrl(url) {
        // Remove protocol if present
        let cleanUrl = url.replace(/^https?:\/\//, "");
        // Check if it's just a port number
        if (/^\d+$/.test(cleanUrl)) {
            return { host: "localhost", port: parseInt(cleanUrl, 10) };
        }
        // Parse host:port format
        const parts = cleanUrl.split(":");
        if (parts.length !== 2) {
            throw new Error(`Invalid cliUrl format: ${url}. Expected "host:port", "http://host:port", or "port"`);
        }
        const host = parts[0] || "localhost";
        const port = parseInt(parts[1], 10);
        if (isNaN(port) || port <= 0 || port > 65535) {
            throw new Error(`Invalid port in cliUrl: ${url}`);
        }
        return { host, port };
    }
    /**
     * Starts the CLI server and establishes a connection.
     *
     * If connecting to an external server (via cliUrl), only establishes the connection.
     * Otherwise, spawns the CLI server process and then connects.
     *
     * This method is called automatically when creating a session if `autoStart` is true (default).
     *
     * @returns A promise that resolves when the connection is established
     * @throws Error if the server fails to start or the connection fails
     *
     * @example
     * ```typescript
     * const client = new CopilotClient({ autoStart: false });
     * await client.start();
     * // Now ready to create sessions
     * ```
     */
    async start() {
        if (this.state === "connected") {
            return;
        }
        this.state = "connecting";
        try {
            // Only start CLI server process if not connecting to external server
            if (!this.isExternalServer) {
                await this.startCLIServer();
            }
            // Connect to the server
            await this.connectToServer();
            // Verify protocol version compatibility
            await this.verifyProtocolVersion();
            this.state = "connected";
        }
        catch (error) {
            this.state = "error";
            throw error;
        }
    }
    /**
     * Stops the CLI server and closes all active sessions.
     *
     * This method performs graceful cleanup:
     * 1. Destroys all active sessions with retry logic
     * 2. Closes the JSON-RPC connection
     * 3. Terminates the CLI server process (if spawned by this client)
     *
     * @returns A promise that resolves with an array of errors encountered during cleanup.
     *          An empty array indicates all cleanup succeeded.
     *
     * @example
     * ```typescript
     * const errors = await client.stop();
     * if (errors.length > 0) {
     *   console.error("Cleanup errors:", errors);
     * }
     * ```
     */
    async stop() {
        const errors = [];
        // Destroy all active sessions with retry logic
        for (const session of this.sessions.values()) {
            const sessionId = session.sessionId;
            let lastError = null;
            // Try up to 3 times with exponential backoff
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    await session.destroy();
                    lastError = null;
                    break; // Success
                }
                catch (error) {
                    lastError = error instanceof Error ? error : new Error(String(error));
                    if (attempt < 3) {
                        // Exponential backoff: 100ms, 200ms
                        const delay = 100 * Math.pow(2, attempt - 1);
                        await new Promise((resolve) => setTimeout(resolve, delay));
                    }
                }
            }
            if (lastError) {
                errors.push(new Error(`Failed to destroy session ${sessionId} after 3 attempts: ${lastError.message}`));
            }
        }
        this.sessions.clear();
        // Close connection
        if (this.connection) {
            try {
                this.connection.dispose();
            }
            catch (error) {
                errors.push(new Error(`Failed to dispose connection: ${error instanceof Error ? error.message : String(error)}`));
            }
            this.connection = null;
        }
        // Clear models cache
        this.modelsCache = null;
        if (this.socket) {
            try {
                this.socket.end();
            }
            catch (error) {
                errors.push(new Error(`Failed to close socket: ${error instanceof Error ? error.message : String(error)}`));
            }
            this.socket = null;
        }
        // Kill CLI process (only if we spawned it)
        if (this.cliProcess && !this.isExternalServer) {
            try {
                this.cliProcess.kill();
            }
            catch (error) {
                errors.push(new Error(`Failed to kill CLI process: ${error instanceof Error ? error.message : String(error)}`));
            }
            this.cliProcess = null;
        }
        this.state = "disconnected";
        this.actualPort = null;
        return errors;
    }
    /**
     * Forcefully stops the CLI server without graceful cleanup.
     *
     * Use this when {@link stop} fails or takes too long. This method:
     * - Clears all sessions immediately without destroying them
     * - Force closes the connection
     * - Sends SIGKILL to the CLI process (if spawned by this client)
     *
     * @returns A promise that resolves when the force stop is complete
     *
     * @example
     * ```typescript
     * // If normal stop hangs, force stop
     * const stopPromise = client.stop();
     * const timeout = new Promise((_, reject) =>
     *   setTimeout(() => reject(new Error("Timeout")), 5000)
     * );
     *
     * try {
     *   await Promise.race([stopPromise, timeout]);
     * } catch {
     *   await client.forceStop();
     * }
     * ```
     */
    async forceStop() {
        this.forceStopping = true;
        // Clear sessions immediately without trying to destroy them
        this.sessions.clear();
        // Force close connection
        if (this.connection) {
            try {
                this.connection.dispose();
            }
            catch {
                // Ignore errors during force stop
            }
            this.connection = null;
        }
        // Clear models cache
        this.modelsCache = null;
        if (this.socket) {
            try {
                this.socket.destroy(); // destroy() is more forceful than end()
            }
            catch {
                // Ignore errors
            }
            this.socket = null;
        }
        // Force kill CLI process (only if we spawned it)
        if (this.cliProcess && !this.isExternalServer) {
            try {
                this.cliProcess.kill("SIGKILL");
            }
            catch {
                // Ignore errors
            }
            this.cliProcess = null;
        }
        this.state = "disconnected";
        this.actualPort = null;
    }
    /**
     * Creates a new conversation session with the Copilot CLI.
     *
     * Sessions maintain conversation state, handle events, and manage tool execution.
     * If the client is not connected and `autoStart` is enabled, this will automatically
     * start the connection.
     *
     * @param config - Optional configuration for the session
     * @returns A promise that resolves with the created session
     * @throws Error if the client is not connected and autoStart is disabled
     *
     * @example
     * ```typescript
     * // Basic session
     * const session = await client.createSession();
     *
     * // Session with model and tools
     * const session = await client.createSession({
     *   model: "gpt-4",
     *   tools: [{
     *     name: "get_weather",
     *     description: "Get weather for a location",
     *     parameters: { type: "object", properties: { location: { type: "string" } } },
     *     handler: async (args) => ({ temperature: 72 })
     *   }]
     * });
     * ```
     */
    async createSession(config = {}) {
        if (!this.connection) {
            if (this.options.autoStart) {
                await this.start();
            }
            else {
                throw new Error("Client not connected. Call start() first.");
            }
        }
        const response = await this.connection.sendRequest("session.create", {
            model: config.model,
            sessionId: config.sessionId,
            reasoningEffort: config.reasoningEffort,
            tools: config.tools?.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: toJsonSchema(tool.parameters),
            })),
            systemMessage: config.systemMessage,
            availableTools: config.availableTools,
            excludedTools: config.excludedTools,
            provider: config.provider,
            requestPermission: !!config.onPermissionRequest,
            requestUserInput: !!config.onUserInputRequest,
            hooks: !!(config.hooks && Object.values(config.hooks).some(Boolean)),
            workingDirectory: config.workingDirectory,
            streaming: config.streaming,
            mcpServers: config.mcpServers,
            customAgents: config.customAgents,
            configDir: config.configDir,
            skillDirectories: config.skillDirectories,
            disabledSkills: config.disabledSkills,
            infiniteSessions: config.infiniteSessions,
        });
        const { sessionId, workspacePath } = response;
        const session = new session_js_1.CopilotSession(sessionId, this.connection, workspacePath);
        session.registerTools(config.tools);
        if (config.onPermissionRequest) {
            session.registerPermissionHandler(config.onPermissionRequest);
        }
        if (config.onUserInputRequest) {
            session.registerUserInputHandler(config.onUserInputRequest);
        }
        if (config.hooks) {
            session.registerHooks(config.hooks);
        }
        this.sessions.set(sessionId, session);
        return session;
    }
    /**
     * Resumes an existing conversation session by its ID.
     *
     * This allows you to continue a previous conversation, maintaining all
     * conversation history. The session must have been previously created
     * and not deleted.
     *
     * @param sessionId - The ID of the session to resume
     * @param config - Optional configuration for the resumed session
     * @returns A promise that resolves with the resumed session
     * @throws Error if the session does not exist or the client is not connected
     *
     * @example
     * ```typescript
     * // Resume a previous session
     * const session = await client.resumeSession("session-123");
     *
     * // Resume with new tools
     * const session = await client.resumeSession("session-123", {
     *   tools: [myNewTool]
     * });
     * ```
     */
    async resumeSession(sessionId, config = {}) {
        if (!this.connection) {
            if (this.options.autoStart) {
                await this.start();
            }
            else {
                throw new Error("Client not connected. Call start() first.");
            }
        }
        const response = await this.connection.sendRequest("session.resume", {
            sessionId,
            reasoningEffort: config.reasoningEffort,
            tools: config.tools?.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: toJsonSchema(tool.parameters),
            })),
            provider: config.provider,
            requestPermission: !!config.onPermissionRequest,
            requestUserInput: !!config.onUserInputRequest,
            hooks: !!(config.hooks && Object.values(config.hooks).some(Boolean)),
            workingDirectory: config.workingDirectory,
            streaming: config.streaming,
            mcpServers: config.mcpServers,
            customAgents: config.customAgents,
            skillDirectories: config.skillDirectories,
            disabledSkills: config.disabledSkills,
            disableResume: config.disableResume,
        });
        const { sessionId: resumedSessionId, workspacePath } = response;
        const session = new session_js_1.CopilotSession(resumedSessionId, this.connection, workspacePath);
        session.registerTools(config.tools);
        if (config.onPermissionRequest) {
            session.registerPermissionHandler(config.onPermissionRequest);
        }
        if (config.onUserInputRequest) {
            session.registerUserInputHandler(config.onUserInputRequest);
        }
        if (config.hooks) {
            session.registerHooks(config.hooks);
        }
        this.sessions.set(resumedSessionId, session);
        return session;
    }
    /**
     * Gets the current connection state of the client.
     *
     * @returns The current connection state: "disconnected", "connecting", "connected", or "error"
     *
     * @example
     * ```typescript
     * if (client.getState() === "connected") {
     *   const session = await client.createSession();
     * }
     * ```
     */
    getState() {
        return this.state;
    }
    /**
     * Sends a ping request to the server to verify connectivity.
     *
     * @param message - Optional message to include in the ping
     * @returns A promise that resolves with the ping response containing the message and timestamp
     * @throws Error if the client is not connected
     *
     * @example
     * ```typescript
     * const response = await client.ping("health check");
     * console.log(`Server responded at ${new Date(response.timestamp)}`);
     * ```
     */
    async ping(message) {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const result = await this.connection.sendRequest("ping", { message });
        return result;
    }
    /**
     * Get CLI status including version and protocol information
     */
    async getStatus() {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const result = await this.connection.sendRequest("status.get", {});
        return result;
    }
    /**
     * Get current authentication status
     */
    async getAuthStatus() {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const result = await this.connection.sendRequest("auth.getStatus", {});
        return result;
    }
    /**
     * List available models with their metadata.
     *
     * Results are cached after the first successful call to avoid rate limiting.
     * The cache is cleared when the client disconnects.
     *
     * @throws Error if not authenticated
     */
    async listModels() {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        // Use promise-based locking to prevent race condition with concurrent calls
        await this.modelsCacheLock;
        let resolveLock;
        this.modelsCacheLock = new Promise((resolve) => {
            resolveLock = resolve;
        });
        try {
            // Check cache (already inside lock)
            if (this.modelsCache !== null) {
                return [...this.modelsCache]; // Return a copy to prevent cache mutation
            }
            // Cache miss - fetch from backend while holding lock
            const result = await this.connection.sendRequest("models.list", {});
            const response = result;
            const models = response.models;
            // Update cache before releasing lock
            this.modelsCache = models;
            return [...models]; // Return a copy to prevent cache mutation
        }
        finally {
            resolveLock();
        }
    }
    /**
     * Verify that the server's protocol version matches the SDK's expected version
     */
    async verifyProtocolVersion() {
        const expectedVersion = (0, sdkProtocolVersion_js_1.getSdkProtocolVersion)();
        const pingResult = await this.ping();
        const serverVersion = pingResult.protocolVersion;
        if (serverVersion === undefined) {
            throw new Error(`SDK protocol version mismatch: SDK expects version ${expectedVersion}, but server does not report a protocol version. ` +
                `Please update your server to ensure compatibility.`);
        }
        if (serverVersion !== expectedVersion) {
            throw new Error(`SDK protocol version mismatch: SDK expects version ${expectedVersion}, but server reports version ${serverVersion}. ` +
                `Please update your SDK or server to ensure compatibility.`);
        }
    }
    /**
     * Gets the ID of the most recently updated session.
     *
     * This is useful for resuming the last conversation when the session ID
     * was not stored.
     *
     * @returns A promise that resolves with the session ID, or undefined if no sessions exist
     * @throws Error if the client is not connected
     *
     * @example
     * ```typescript
     * const lastId = await client.getLastSessionId();
     * if (lastId) {
     *   const session = await client.resumeSession(lastId);
     * }
     * ```
     */
    async getLastSessionId() {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const response = await this.connection.sendRequest("session.getLastId", {});
        return response.sessionId;
    }
    /**
     * Deletes a session and its data from disk.
     *
     * This permanently removes the session and all its conversation history.
     * The session cannot be resumed after deletion.
     *
     * @param sessionId - The ID of the session to delete
     * @returns A promise that resolves when the session is deleted
     * @throws Error if the session does not exist or deletion fails
     *
     * @example
     * ```typescript
     * await client.deleteSession("session-123");
     * ```
     */
    async deleteSession(sessionId) {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const response = await this.connection.sendRequest("session.delete", {
            sessionId,
        });
        const { success, error } = response;
        if (!success) {
            throw new Error(`Failed to delete session ${sessionId}: ${error || "Unknown error"}`);
        }
        // Remove from local sessions map if present
        this.sessions.delete(sessionId);
    }
    /**
     * Lists all available sessions known to the server.
     *
     * Returns metadata about each session including ID, timestamps, and summary.
     *
     * @returns A promise that resolves with an array of session metadata
     * @throws Error if the client is not connected
     *
     * @example
     * ```typescript
     * const sessions = await client.listSessions();
     * for (const session of sessions) {
     *   console.log(`${session.sessionId}: ${session.summary}`);
     * }
     * ```
     */
    async listSessions() {
        if (!this.connection) {
            throw new Error("Client not connected");
        }
        const response = await this.connection.sendRequest("session.list", {});
        const { sessions } = response;
        return sessions.map((s) => ({
            sessionId: s.sessionId,
            startTime: new Date(s.startTime),
            modifiedTime: new Date(s.modifiedTime),
            summary: s.summary,
            isRemote: s.isRemote,
        }));
    }
    /**
     * Start the CLI server process
     */
    async startCLIServer() {
        return new Promise((resolve, reject) => {
            const args = [
                ...this.options.cliArgs,
                "--server",
                "--log-level",
                this.options.logLevel,
            ];
            // Choose transport mode
            if (this.options.useStdio) {
                args.push("--stdio");
            }
            else if (this.options.port > 0) {
                args.push("--port", this.options.port.toString());
            }
            // Add auth-related flags
            if (this.options.githubToken) {
                args.push("--auth-token-env", "COPILOT_SDK_AUTH_TOKEN");
            }
            if (!this.options.useLoggedInUser) {
                args.push("--no-auto-login");
            }
            // Suppress debug/trace output that might pollute stdout
            const envWithoutNodeDebug = { ...this.options.env };
            delete envWithoutNodeDebug.NODE_DEBUG;
            // Set auth token in environment if provided
            if (this.options.githubToken) {
                envWithoutNodeDebug.COPILOT_SDK_AUTH_TOKEN = this.options.githubToken;
            }
            // If cliPath is a .js file, spawn it with node
            // Note that we can't rely on the shebang as Windows doesn't support it
            const isJsFile = this.options.cliPath.endsWith(".js");
            const isAbsolutePath = this.options.cliPath.startsWith("/") || /^[a-zA-Z]:/.test(this.options.cliPath);
            let command;
            let spawnArgs;
            if (isJsFile) {
                command = "node";
                spawnArgs = [this.options.cliPath, ...args];
            }
            else if (process.platform === "win32" && !isAbsolutePath) {
                // On Windows, spawn doesn't search PATHEXT, so use cmd /c to resolve the executable.
                command = "cmd";
                spawnArgs = ["/c", `${this.options.cliPath}`, ...args];
            }
            else {
                command = this.options.cliPath;
                spawnArgs = args;
            }
            this.cliProcess = (0, node_child_process_1.spawn)(command, spawnArgs, {
                stdio: this.options.useStdio
                    ? ["pipe", "pipe", "pipe"]
                    : ["ignore", "pipe", "pipe"],
                cwd: this.options.cwd,
                env: envWithoutNodeDebug,
            });
            let stdout = "";
            let resolved = false;
            // For stdio mode, we're ready immediately after spawn
            if (this.options.useStdio) {
                resolved = true;
                resolve();
            }
            else {
                // For TCP mode, wait for port announcement
                this.cliProcess.stdout?.on("data", (data) => {
                    stdout += data.toString();
                    const match = stdout.match(/listening on port (\d+)/i);
                    if (match && !resolved) {
                        this.actualPort = parseInt(match[1], 10);
                        resolved = true;
                        resolve();
                    }
                });
            }
            this.cliProcess.stderr?.on("data", (data) => {
                // Forward CLI stderr to parent's stderr so debug logs are visible
                const lines = data.toString().split("\n");
                for (const line of lines) {
                    if (line.trim()) {
                        process.stderr.write(`[CLI subprocess] ${line}\n`);
                    }
                }
            });
            this.cliProcess.on("error", (error) => {
                if (!resolved) {
                    resolved = true;
                    reject(new Error(`Failed to start CLI server: ${error.message}`));
                }
            });
            this.cliProcess.on("exit", (code) => {
                if (!resolved) {
                    resolved = true;
                    reject(new Error(`CLI server exited with code ${code}`));
                }
                else if (this.options.autoRestart && this.state === "connected") {
                    void this.reconnect();
                }
            });
            // Timeout after 10 seconds
            setTimeout(() => {
                if (!resolved) {
                    resolved = true;
                    reject(new Error("Timeout waiting for CLI server to start"));
                }
            }, 10000);
        });
    }
    /**
     * Connect to the CLI server (via socket or stdio)
     */
    async connectToServer() {
        if (this.options.useStdio) {
            return this.connectViaStdio();
        }
        else {
            return this.connectViaTcp();
        }
    }
    /**
     * Connect via stdio pipes
     */
    async connectViaStdio() {
        if (!this.cliProcess) {
            throw new Error("CLI process not started");
        }
        // Add error handler to stdin to prevent unhandled rejections during forceStop
        this.cliProcess.stdin?.on("error", (err) => {
            if (!this.forceStopping) {
                throw err;
            }
        });
        // Create JSON-RPC connection over stdin/stdout
        this.connection = (0, node_js_1.createMessageConnection)(new node_js_1.StreamMessageReader(this.cliProcess.stdout), new node_js_1.StreamMessageWriter(this.cliProcess.stdin));
        this.attachConnectionHandlers();
        this.connection.listen();
    }
    /**
     * Connect to the CLI server via TCP socket
     */
    async connectViaTcp() {
        if (!this.actualPort) {
            throw new Error("Server port not available");
        }
        return new Promise((resolve, reject) => {
            this.socket = new node_net_1.Socket();
            this.socket.connect(this.actualPort, this.actualHost, () => {
                // Create JSON-RPC connection
                this.connection = (0, node_js_1.createMessageConnection)(new node_js_1.StreamMessageReader(this.socket), new node_js_1.StreamMessageWriter(this.socket));
                this.attachConnectionHandlers();
                this.connection.listen();
                resolve();
            });
            this.socket.on("error", (error) => {
                reject(new Error(`Failed to connect to CLI server: ${error.message}`));
            });
        });
    }
    attachConnectionHandlers() {
        if (!this.connection) {
            return;
        }
        this.connection.onNotification("session.event", (notification) => {
            this.handleSessionEventNotification(notification);
        });
        this.connection.onRequest("tool.call", async (params) => await this.handleToolCallRequest(params));
        this.connection.onRequest("permission.request", async (params) => await this.handlePermissionRequest(params));
        this.connection.onRequest("userInput.request", async (params) => await this.handleUserInputRequest(params));
        this.connection.onRequest("hooks.invoke", async (params) => await this.handleHooksInvoke(params));
        this.connection.onClose(() => {
            if (this.state === "connected" && this.options.autoRestart) {
                void this.reconnect();
            }
        });
        this.connection.onError((_error) => {
            // Connection errors are handled via autoRestart if enabled
        });
    }
    handleSessionEventNotification(notification) {
        if (typeof notification !== "object" ||
            !notification ||
            !("sessionId" in notification) ||
            typeof notification.sessionId !== "string" ||
            !("event" in notification)) {
            return;
        }
        const session = this.sessions.get(notification.sessionId);
        if (session) {
            session._dispatchEvent(notification.event);
        }
    }
    async handleToolCallRequest(params) {
        if (!params ||
            typeof params.sessionId !== "string" ||
            typeof params.toolCallId !== "string" ||
            typeof params.toolName !== "string") {
            throw new Error("Invalid tool call payload");
        }
        const session = this.sessions.get(params.sessionId);
        if (!session) {
            throw new Error(`Unknown session ${params.sessionId}`);
        }
        const handler = session.getToolHandler(params.toolName);
        if (!handler) {
            return { result: this.buildUnsupportedToolResult(params.toolName) };
        }
        return await this.executeToolCall(handler, params);
    }
    async executeToolCall(handler, request) {
        try {
            const invocation = {
                sessionId: request.sessionId,
                toolCallId: request.toolCallId,
                toolName: request.toolName,
                arguments: request.arguments,
            };
            const result = await handler(request.arguments, invocation);
            return { result: this.normalizeToolResult(result) };
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                result: {
                    // Don't expose detailed error information to the LLM for security reasons
                    textResultForLlm: "Invoking this tool produced an error. Detailed information is not available.",
                    resultType: "failure",
                    error: message,
                    toolTelemetry: {},
                },
            };
        }
    }
    async handlePermissionRequest(params) {
        if (!params || typeof params.sessionId !== "string" || !params.permissionRequest) {
            throw new Error("Invalid permission request payload");
        }
        const session = this.sessions.get(params.sessionId);
        if (!session) {
            throw new Error(`Session not found: ${params.sessionId}`);
        }
        try {
            const result = await session._handlePermissionRequest(params.permissionRequest);
            return { result };
        }
        catch (_error) {
            // If permission handler fails, deny the permission
            return {
                result: {
                    kind: "denied-no-approval-rule-and-could-not-request-from-user",
                },
            };
        }
    }
    async handleUserInputRequest(params) {
        if (!params ||
            typeof params.sessionId !== "string" ||
            typeof params.question !== "string") {
            throw new Error("Invalid user input request payload");
        }
        const session = this.sessions.get(params.sessionId);
        if (!session) {
            throw new Error(`Session not found: ${params.sessionId}`);
        }
        const result = await session._handleUserInputRequest({
            question: params.question,
            choices: params.choices,
            allowFreeform: params.allowFreeform,
        });
        return result;
    }
    async handleHooksInvoke(params) {
        if (!params ||
            typeof params.sessionId !== "string" ||
            typeof params.hookType !== "string") {
            throw new Error("Invalid hooks invoke payload");
        }
        const session = this.sessions.get(params.sessionId);
        if (!session) {
            throw new Error(`Session not found: ${params.sessionId}`);
        }
        const output = await session._handleHooksInvoke(params.hookType, params.input);
        return { output };
    }
    normalizeToolResult(result) {
        if (result === undefined || result === null) {
            return {
                textResultForLlm: "Tool returned no result",
                resultType: "failure",
                error: "tool returned no result",
                toolTelemetry: {},
            };
        }
        // ToolResultObject passes through directly (duck-type check)
        if (this.isToolResultObject(result)) {
            return result;
        }
        // Everything else gets wrapped as a successful ToolResultObject
        const textResult = typeof result === "string" ? result : JSON.stringify(result);
        return {
            textResultForLlm: textResult,
            resultType: "success",
            toolTelemetry: {},
        };
    }
    isToolResultObject(value) {
        return (typeof value === "object" &&
            value !== null &&
            "textResultForLlm" in value &&
            typeof value.textResultForLlm === "string" &&
            "resultType" in value);
    }
    buildUnsupportedToolResult(toolName) {
        return {
            textResultForLlm: `Tool '${toolName}' is not supported by this client instance.`,
            resultType: "failure",
            error: `tool '${toolName}' not supported`,
            toolTelemetry: {},
        };
    }
    /**
     * Attempt to reconnect to the server
     */
    async reconnect() {
        this.state = "disconnected";
        try {
            await this.stop();
            await this.start();
        }
        catch (_error) {
            // Reconnection failed
        }
    }
}
exports.CopilotClient = CopilotClient;
//# sourceMappingURL=client.js.map