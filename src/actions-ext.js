/* globals UndoManager, SERVER_ADDRESS, ActionManager, SnapActions, NetsBloxSerializer,
   HintInputSlotMorph, Action, copy, BlockEditorMorph*/
// NetsBlox Specific Actions
SnapActions.addActions(
    'addMessageType',
    'deleteMessageType',

    //Neural Network actions
    'addNNNode',
    'removeNNNode',
    'setNNNodePosition',
    'makeCustomNNNode',
    'deleteCustomNNNode',
    'addNNEdges',
    'deleteNNEdges',
    'duplicateNNNodes',
    'setNNNodeIndex',
    'cleanUpNN',
    'setNNEdgeWeight',
    'renameCustomNNNode',
    'addNN',
    'renameNN',
    'deleteNN',
    'stackNNNodes',
    'unstackNNNodes',
);

ActionManager.URL = 'ws://' + SERVER_ADDRESS + '/collaboration';
ActionManager.prototype._deleteMessageType = function(name) {
    var fields = this.ide().stage.messageTypes.getMsgType(name).fields;
    return [name, fields];
};

ActionManager.prototype.onAddMessageType = function(name, fields) {
    var ide = this.ide();
    ide.stage.addMessageType({
        name: name,
        fields: fields
    });
    ide.flushBlocksCache('network');  //  b/c of inheritance
    ide.refreshPalette();
    this.completeAction();
};

ActionManager.prototype.onDeleteMessageType = function(name) {
    var ide = this.ide();
    ide.stage.deleteMessageType(name);
    ide.flushBlocksCache('network');  //  b/c of inheritance
    ide.refreshPalette();
    this.completeAction();
};

// HintInputSlotMorph support
ActionManager.prototype._setField = function(field, value) {
    var fieldId = this.getId(field),
        oldValue = field.contents().text;

    if (field instanceof HintInputSlotMorph && field.empty) {
        oldValue = '';
    }

    return [
        fieldId,
        value,
        oldValue
    ];
};

UndoManager.Invert.addMessageType = function() {
    return 'deleteMessageType';
};

UndoManager.Invert.deleteMessageType = function() {
    return 'addMessageType';
};

SnapActions.serializer = new NetsBloxSerializer();

SnapActions.onMessage = function(msg) {
    ActionManager.prototype.onMessage.apply(this, arguments);
    if (location.hash.indexOf('collaborate') !== -1) {
        location.hash = '';
    }
    if (msg.type === 'session-user-count') {
        this.sessionUsersCount = msg.value;
    }
};

SnapActions.requestMissingActions = async function(silent) {
    const {sockets, cloud, room} = this.ide();
    if (!sockets.inActionRequest && !room.isLeader()) {
        sockets.inActionRequest = true;
        const leader = room.getLeaderID();
        const response = await sockets.sendIDERequest({
            type: 'request-actions',
            projectId: cloud.projectId,
            roleId: cloud.roleId,
            actionId: this.lastSeen,
        }, leader);
        console.log({response});
        sockets.inActionRequest = false;
    }
};

SnapActions.onReceiveAction = function(msg) {
    // If the message is not building on the current commit, then
    // request the commits up until our current commit

    var lastId = this.lastSeen;
    if (this.queuedActions.length) {
        lastId = this.queuedActions[this.queuedActions.length-1].id;
    }
    var missingActions = lastId < (msg.id - 1);

    if (missingActions) {
        return this.requestMissingActions(false);
    }

    ActionManager.prototype.onReceiveAction.apply(this, arguments);
};

SnapActions.completeAction = function(error) {
    if (error) {
        try {
            this.ide().submitBugReport(null, error);
        } catch(err) {
            console.error('Unable to submit bug report:', err);
        }
    }
    return ActionManager.prototype.completeAction.apply(this, arguments);
};

SnapActions.submitIfAllowed = function(event) {
    var myself = this,
        ide = this.ide(),
        room = ide.room;

    if (event.type === 'openProject') {
        this.submitAction(event);
    } else if (room.isCapturingTrace()) {
        ide.promptExitTraceCapture(function() {
            myself.submitIfAllowed(event);
        });
    } else if (room.isReplayingTrace()) {
        ide.promptExitTraceReplay(function() {
            myself.submitIfAllowed(event);
        });
    } else if (!room.isEditable()) {
        ide.tryElevatePermissions(ide.cloud.projectId, room);
    } else {
        ActionManager.prototype.submitIfAllowed.call(this, event);
    }
};

SnapActions.isReadOnly = function() {
    var room = this.ide().room;
    var isEditable = room.isEditable() &&
        !room.isCapturingTrace() &&
        !room.isReplayingTrace() &&
        !this.ide().isReplayMode;

    return !isEditable;
};

// Neural Networks
//
// Every edit made in the Neural Network tab is an action, so that it can be
// undone and is shared with collaborators. The actions differ in name only
// (which tells what was done, for example in a recording of a session).
// They all work the same way: the first argument is a list of operations
// on the project's networks and node types as plain data, the second one
// the operations which undo them (see NNWorkspace.applyOps in nn-model.js;
// NNManagerMorph in nn.js makes them).
//
// Weight changes made by running scripts are not actions: a training loop
// would flood the collaboration channel and the undo history.

ActionManager.NN_ACTIONS = [
    'addNNNode',
    'removeNNNode',
    'setNNNodePosition',
    'duplicateNNNodes',
    'setNNNodeIndex',
    'cleanUpNN',
    'addNNEdges',
    'deleteNNEdges',
    'setNNEdgeWeight',
    'makeCustomNNNode',
    'renameCustomNNNode',
    'deleteCustomNNNode',
    'addNN',
    'renameNN',
    'deleteNN',
    'stackNNNodes',
    'unstackNNNodes'
];

// all of them are undone together, in the Neural Network tab
ActionManager.NN_OWNER = 'nn';

ActionManager.NN_ACTIONS.forEach(function(name) {
    SnapActions['on' + name[0].toUpperCase() + name.slice(1)] = function(ops) {
        this.applyNNOps(ops);
    };

    ActionManager.OwnerFor[name] = function() {
        return ActionManager.NN_OWNER;
    };

    UndoManager.Invert[name] = function(args) {
        return [args[1], args[0]];
    };
});

SnapActions.applyNNOps = function(ops) {
    var myself = this,
        ide = this.ide(),
        stage = ide.stage,
        isMine = !this.currentEvent || this.isOwnAction(this.currentEvent);

    stage.nnWorkspace.applyOps(ops, {
        loadDefinition: function(xml) {
            var serializer = myself.serializer,
                definition;

            serializer.project = ide;
            definition = serializer.loadNNNodeDefinition(
                serializer.parse(xml),
                stage
            );
            // its script is edited in a block editor, like a custom block's
            myself.loadCustomBlocks([definition.definition], stage);
            return definition;
        },
        unloadDefinition: function(definition) {
            var id = definition.definition.id;

            ide.world().children.slice().forEach(function(morph) {
                if (morph instanceof BlockEditorMorph &&
                        morph.definition === definition.definition) {
                    morph.destroy();
                }
            });
            delete myself._customBlocks[id];
            delete myself._customBlockOwner[id];
        }
    });
    if (ide.nn) {
        ide.nn.edited(ops, isMine);
    }
    this.completeAction();
};

// the scripts of custom nodes are edited in block editors, like those of
// custom blocks
SnapActions._loadOwner = SnapActions.loadOwner;
SnapActions.loadOwner = function(owner) {
    this._loadOwner(owner);
    if (owner.nnWorkspace) {
        this.loadCustomBlocks(
            owner.nnWorkspace.definitions.map(function(definition) {
                return definition.definition;
            }),
            owner
        );
    }
};
