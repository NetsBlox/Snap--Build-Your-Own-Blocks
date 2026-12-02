/* globals FrameMorph, ScrollFrameMorph, PushButtonMorph, Morph, StringMorph,
   HandMorph, SymbolMorph, SyntaxElementMorph, ActionManager, SnapUndo, NeuralNetwork,
   List, TableDialogMorph, MenuMorph, DialogBoxMorph, BlockEditorMorph, IDE_Morph, SpriteMorph,
   StageMorph, Color, Point, Rectangle, WHITE, CLEAR, nop, radians, localize,
   SnapActions, NNNode, NNNodeDefinition, PrototypeHatBlockMorph,
   BlockLabelFragmentMorph, BlockLabelPlaceHolderMorph,
   BlockInputFragmentMorph, CustomReporterBlockMorph, MorphicPreferences */
/** @import { Morph, BoxMorph } from "../morphic.js" */
/** @import { IDE_Morph } from "../gui.js" */
/** @import { SpriteMorph } from "../objects.js" */
/** @import { PushButtonMorph } from "../widgets.js" */
/** @typedef {"input" | "output" | "sum" | "relu" | "sigmoid" | "custom"} NodeType */

// TODO: Colors should be moved to a IDE_Morph Prototype property
const NN_HIGHLIGHT_COLOR = new Color(153, 255, 213);

// Selecting works with the shift key held down. Whether it is comes with
// each mouse event and is noted on the hand. (The world's "currentKey" can
// miss the key being let go, e.g. right after a click, and would then keep
// selecting.)
// Undo and redo (also with ctrl-z and ctrl-y) work on what is being
// edited: in the Neural Network tab that is the networks.
(function () {
    const getActiveEntity = IDE_Morph.prototype.getActiveEntity;

    IDE_Morph.prototype.getActiveEntity = function () {
        if (this.currentTab === 'nn' &&
                !(this.activeEditor instanceof BlockEditorMorph)) {
            return ActionManager.NN_OWNER;
        }
        return getActiveEntity.call(this);
    };
})();

['processMouseDown', 'processMouseUp'].forEach(selector => {
    const original = HandMorph.prototype[selector];
    HandMorph.prototype[selector] = function (event) {
        this.isShiftDown = !!(event && event.shiftKey);
        return original.apply(this, arguments);
    };
});

// Scrolling with the ctrl (or cmd) key held down zooms the node editor, as
// does pinching on a trackpad (which comes as such a scroll)
(function () {
    const original = HandMorph.prototype.processMouseScroll;
    HandMorph.prototype.processMouseScroll = function (event) {
        this.isZoomScroll = !!(event && (event.ctrlKey || event.metaKey));
        return original.apply(this, arguments);
    };
})();

// The Neural Network tab: a node editor which is a view of the model in
// nn-model.js. Every gesture calls the model API and the morphs are then
// redrawn from the model (see NNManagerMorph.step).

// NNEdge is the view of one NNEdgeModel: it only holds the model's id plus
// what is needed for drawing and hit-testing
class NNEdge {
    constructor(id) {
        this.id = id;
        this.labelBounds = null;  // of the weight label, in canvas coordinates
    }
}

class NNInputMorph extends Morph {
    constructor() {
        super();
        this.setExtent(new Point(10, 10));
        this.mouseMove = nop;
        this.highlighted = false;
        this.color = IDE_Morph.prototype.buttonLabelColor;
    }

    mouseClickLeft() {
        /** @type {NNFrameMorph?} */
        const graph = this.parentThatIsA(NNFrameMorph),
            node = this.parentThatIsA(NNNodeMorph);
        if (graph && node && node.nodeId !== null) {
            graph.clickedPort('to', node.nodeId);
        }
    }

    setHighlighted(highlighted) {
        if (highlighted !== this.highlighted) {
            this.highlighted = highlighted;
            this.rerender();
        }
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const center = this.width() / 2;
        const radius = center - 0.5;
        ctx.beginPath();
        ctx.arc(center, center, radius, radians(0), radians(360));
        ctx.fillStyle = this.color.toString();
        ctx.fill();

        if (this.highlighted) {
            ctx.strokeStyle = NN_HIGHLIGHT_COLOR.toString();
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }
}

class NNOutputMorph extends Morph {
    constructor() {
        super();
        this.setExtent(new Point(10, 10));
        this.mouseMove = nop;
        this.color = IDE_Morph.prototype.buttonLabelColor;
        this.highlighted = false;
    }

    mouseClickLeft() {
        /** @type {NNFrameMorph?} */
        const graph = this.parentThatIsA(NNFrameMorph),
            node = this.parentThatIsA(NNNodeMorph);
        if (graph && node && node.nodeId !== null) {
            graph.clickedPort('from', node.nodeId);
        }
    }

    setHighlighted(highlighted) {
        if (highlighted !== this.highlighted) {
            this.highlighted = highlighted;
            this.rerender();
        }
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const center = this.width() / 2;
        const radius = center - 0.5;
        ctx.beginPath();
        ctx.arc(center, center, radius, radians(0), radians(360));
        ctx.fillStyle = this.color.toString();
        ctx.fill();

        if (this.highlighted) {
            ctx.strokeStyle = NN_HIGHLIGHT_COLOR.toString();
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }
}

class NNNodeMorph extends Morph {
    /**
     * @param {NodeType} type
     * @param {NNNodeDefinition=} definition - for custom nodes
     */
    constructor(type, definition) {
        super();

        this.nodeType = type;
        this.definition = definition || null;
        this.nodeId = null;  // set once the node is part of a network
        this.isTemplate = true;  // palette nodes are copied when dragged
        this.selected = false;
        this.scale = 1;  // set by the canvas, which can be zoomed
        this.stackSize = 0;  // in a stack: how many nodes it has (else 0)
        this.isFrontOfStack = false;

        this.setColor(NNNodeMorph.colorFor(type));

        this.name = new StringMorph('');
        this.name.isBold = true;
        this.name.fontSize = NNNodeMorph.FONT_SIZE;
        this.name.setColor(WHITE);
        this.add(this.name);

        if (NNNode.TYPES[type].input) {
            this.input = new NNInputMorph();
            this.add(this.input);
        }
        if (NNNode.TYPES[type].output) {
            this.output = new NNOutputMorph();
            this.add(this.output);
        }

        this.setLabel(
            definition ? definition.name : localize(NNNode.TYPES[type].name)
        );
    }

    // the morph for a node of the given type: input and output nodes have
    // their own shapes
    static forType(type, definition) {
        switch (type) {
        case 'input':
            return new NNInputNodeMorph();
        case 'output':
            return new NNOutputNodeMorph();
        default:
            return new NNNodeMorph(type, definition);
        }
    }

    static colorFor(type) {
        const colors = SpriteMorph.prototype.blockColor;
        switch (type) {
        case 'input':
            return colors.control;
        case 'output':
            return colors.variables;
        case 'custom':
            return colors.nn;
        default:
            return colors.operators;
        }
    }

    // how big I am: 1 is NNNodeMorph.SIZE
    setScale(scale) {
        if (scale === this.scale) {
            return;
        }
        this.scale = scale;
        [this.input, this.output].forEach(port => {
            if (port) {
                port.setExtent(new Point(10, 10).multiplyBy(scale));
            }
        });
        this.setLabel(this.labelText);
    }

    // Dragged out of the palette: as big as the nodes on the canvas, and
    // still under the mouse where it was picked up
    reactToTemplateCopy() {
        const manager = this.nnManager,
            world = manager ? manager.world() : null;

        if (!world) {
            return;
        }
        const scale = manager.graph.canvas.scale(),
            hand = world.hand.position(),
            // where in me the mouse is, from 0 to 1
            grip = hand.subtract(this.position()).divideBy(this.width());

        this.setScale(scale);
        this.setPosition(hand.subtract(grip.multiplyBy(this.width())));
    }

    // in a stack of the given size (0: not in one); the node in front
    // shows how many there are
    setStack(size, isFront) {
        if (size !== this.stackSize || isFront !== this.isFrontOfStack) {
            this.stackSize = size;
            this.isFrontOfStack = isFront;
            this.rerender();
        }
    }

    setLabel(text) {
        const scale = this.scale,
            maxWidth = (NNNodeMorph.SIZE - 16) * scale;
        let label = text;

        this.labelText = text;
        this.name.text = label;
        this.name.fontSize = NNNodeMorph.FONT_SIZE * scale;
        this.name.fixLayout();
        // a long name is shown smaller before it is cut short
        while (this.name.width() > maxWidth &&
                this.name.fontSize > NNNodeMorph.MIN_FONT_SIZE * scale) {
            this.name.fontSize -= Math.max(0.5, scale);
            this.name.fixLayout();
        }
        while (this.name.width() > maxWidth && label.length > 1) {
            label = label.slice(0, -1);
            this.name.text = label + '…';
            this.name.fixLayout();
        }
        this.fixLayout();
        this.rerender();
    }

    fixLayout() {
        const size = NNNodeMorph.SIZE * this.scale;

        this.bounds.setExtent(new Point(size, size));
        this.name.setCenter(this.center());
        // (too small to read when zoomed far out)
        this.name.isVisible = this.name.fontSize >= 4;

        if (this.input) {
            this.input.setCenter(new Point(this.left(), this.center().y));
        }
        if (this.output) {
            this.output.setCenter(new Point(this.right(), this.center().y));
        }
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const scale = this.scale;

        this.shape(ctx);
        ctx.closePath();
        ctx.fillStyle = this.color.toString();
        ctx.fill();

        if (this.stackSize) {  // an edge, so the cards of a stack stand apart
            ctx.save();
            ctx.clip();
            ctx.strokeStyle = this.color.darker(35).toString();
            ctx.lineWidth = Math.max(1, 3 * scale);
            ctx.stroke();
            ctx.restore();
        }
        if (this.selected) {  // a border, just inside my shape
            ctx.save();
            ctx.clip();
            ctx.strokeStyle = NN_HIGHLIGHT_COLOR.toString();
            ctx.lineWidth = 8 * scale;
            ctx.stroke();
            ctx.restore();
        }
        if (this.stackSize && this.isFrontOfStack) {  // "x16"
            const text = '\u00D7' + this.stackSize,
                fontSize = Math.max(7, 13 * scale);
            ctx.font = 'bold ' + fontSize + 'px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = this.color.darker(45).toString();
            ctx.fillText(text, this.width() / 2, this.height() * 0.78);
        }
    }

    // my outline, as a path
    /** @param {CanvasRenderingContext2D} ctx */
    shape(ctx) {
        const halfWidth = this.width() / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(0), radians(360));
    }

    // private - the corners of the flat side of a half circle
    rounding() {
        return 10 * this.scale;
    }

    setSelected(selected) {
        if (selected !== this.selected) {
            this.selected = selected;
            this.rerender();
        }
    }

    // shift-click selects me, or takes me out of the selection
    mouseClickLeft(position) {
        const canvas = this.parent instanceof NNFrameMorph ? this.parent : null;

        if (canvas && canvas.selectBox) {  // the end of a shift-drag
            canvas.finishSelection();
        } else if (canvas && this.world().hand.isShiftDown) {
            canvas.toggleSelection(this.nodeId);
        } else if (canvas) {
            canvas.mouseClickLeft(position);
        }
    }

    manager() {
        const ide = this.parentThatIsA(IDE_Morph) ||
            (this.world() && this.world().children[0]);
        return ide ? ide.nn : null;
    }

    // Dropping me on the canvas places or moves me and dropping me on a
    // palette deletes me (both handled by the drop target). Anywhere else
    // I go back to where I came from.
    justDropped() {
        const ide = this.parentThatIsA(IDE_Morph),
            manager = this.manager();

        if (this.parent instanceof NNFrameMorph ||
                (ide && this.parent === ide.palette) ||
                (this.parent && this.parent.parent instanceof NNPaletteMorph)) {
            return;
        }
        this.destroy();
        if (manager) {
            manager.graph.canvas.rebuild();
        }
    }

    // remove me from my network (if I am part of one)
    remove() {
        const manager = this.manager();

        // gone from wherever it was dropped (if the network keeps the node,
        // e.g. while disconnected, the canvas shows it again)
        this.destroy();
        if (this.nodeId !== null && manager) {
            manager.graph.canvas.removeNodes([this.nodeId]);
        }
    }

    // What the hand picks up when I am dragged: all the selected nodes
    // together, if I am one of several
    selectForEdit() {
        const canvas = this.parent instanceof NNFrameMorph ? this.parent : null;

        if (!canvas || !canvas.network) {
            return this;
        }
        // the selection if I am in it, and the rest of my stack
        const ids = canvas.network.withStacks(
            canvas.selections.includes(this.nodeId) ?
                canvas.selections : [this.nodeId]
        );
        return ids.length > 1 ? new NNNodeGroupMorph(canvas, ids) : this;
    }

    userMenu() {
        const manager = this.manager(),
            menu = new MenuMorph(this);

        if (!manager) {
            return null;
        }
        if (this.nodeId === null) {  // a node type in the palette
            if (this.definition) {
                menu.addItem('edit...', () =>
                    manager.editDefinition(this.definition)
                );
                menu.addItem('rename...', () =>
                    manager.renameDefinition(this.definition)
                );
                menu.addItem('duplicate', () =>
                    manager.duplicateDefinition(this.definition)
                );
                menu.addItem('delete', () =>
                    manager.deleteDefinition(this.definition)
                );
            } else if (NNNodeDefinition.SCRIPTS[this.nodeType]) {
                menu.addItem('edit a copy...', () =>
                    manager.editCopyOf(this.nodeType)
                );
            } else {
                return null;
            }
            return menu;
        }

        const canvas = manager.graph.canvas,
            node = manager.currentNetwork().nodes.get(this.nodeId);

        if (canvas.selections.includes(this.nodeId)) {
            // what can be done with all the selected nodes comes first
            canvas.addSelectionItems(menu);
            menu.addLine();
        }
        if (this.definition) {
            menu.addItem('edit definition...', () =>
                manager.editDefinition(this.definition)
            );
        }
        if (this.nodeType === 'input' || this.nodeType === 'output') {
            menu.addItem('set index...', () => manager.setNodeIndex(this.nodeId));
        }
        if (node) {  // the weights inside of me, and where they are among
            // the weights of the network
            node.weights.forEach(weights => {
                const first = manager.currentNetwork()
                        .nodeWeightsPosition(node.id, weights.name),
                    last = first + weights.cells.length - 1;
                menu.addItem(
                    localize('weights') + ' ' + weights.name +
                        (weights.shape.length ?
                            ' (' + weights.describeShape() + ')' : '') +
                        ': #' + first + (last > first ? ' - #' + last : '') +
                        '...',
                    () => manager.showNodeWeights(node.id, weights.name),
                    null, null, null, null, null, null,
                    true  // verbatim
                );
            });
        }
        if (node && node.stack !== null) {
            menu.addItem(
                'unstack',
                () => canvas.unstack([this.nodeId]),
                'lay out the nodes of\nthis stack in a column'
            );
        }
        menu.addItem('duplicate', () => canvas.duplicate(
            canvas.network.withStacks([this.nodeId])
        ));
        menu.addItem(
            'disconnect',
            () => canvas.disconnect([this.nodeId]),
            'remove all the connections\nof this node'
        );
        menu.addItem('delete', () => this.remove());
        return menu;
    }
}

NNNodeMorph.SIZE = 100;
NNNodeMorph.FONT_SIZE = 18;
NNNodeMorph.MIN_FONT_SIZE = 11;

// a half circle: flat on the left, where nothing can connect
class NNInputNodeMorph extends NNNodeMorph {
    constructor() {
        super("input");
    }

    /** @param {CanvasRenderingContext2D} ctx */
    shape(ctx) {
        const rounding = this.rounding();
        const width = this.width();
        const height = this.height();
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(-90), radians(90));
        ctx.arcTo(0, height, 0, halfHeight, rounding);
        ctx.arcTo(0, 0, halfWidth, 0, rounding);
    }
}

// a half circle: flat on the right, where nothing can connect
class NNOutputNodeMorph extends NNNodeMorph {
    constructor() {
        super("output");
    }

    /** @param {CanvasRenderingContext2D} ctx */
    shape(ctx) {
        const rounding = this.rounding();
        const width = this.width();
        const height = this.height();
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(90), radians(270));
        ctx.arcTo(width, 0, width, halfHeight, rounding);
        ctx.arcTo(width, height, halfWidth, height, rounding);
    }
}

// The selected nodes while they are being dragged together. They are put
// on this invisible morph, which is what the hand moves around, and taken
// off again where it is dropped.
class NNNodeGroupMorph extends Morph {
    constructor(canvas, ids) {
        super();
        // (in the order they are drawn, so that stacks look the same)
        const nodes = canvas.children.filter(morph =>
            morph instanceof NNNodeMorph && ids.includes(morph.nodeId)
        );

        this.isDraggable = true;
        this.noDropShadow = true;
        this.canvas = canvas;
        this.bounds = nodes
            .map(morph => morph.fullBounds())
            .reduce((all, each) => all.merge(each));
        canvas.add(this);
        nodes.forEach(morph => this.add(morph));
    }

    render() {
        // nothing to see but my nodes
    }

    nodes() {
        return this.children.filter(morph => morph instanceof NNNodeMorph);
    }

    // Dropped on the canvas my nodes are moved and dropped on a palette
    // they are deleted (both handled by the drop target). Anywhere else
    // they go back to where they came from.
    justDropped() {
        const ide = this.parentThatIsA(IDE_Morph);

        if (this.parent instanceof NNFrameMorph ||
                (ide && this.parent === ide.palette) ||
                (this.parent && this.parent.parent instanceof NNPaletteMorph)) {
            return;
        }
        this.destroy();
        this.canvas.rebuild();
    }

    // delete my nodes
    remove() {
        const ids = this.nodes().map(morph => morph.nodeId);

        this.destroy();
        this.canvas.removeNodes(ids);
    }
}

// The area dragged out with the shift key held down. The nodes it touches
// are selected, which so far only highlights their ports.
class NNSelectBox {
    constructor(anchor) {
        this.anchor = anchor;
    }

    // the nodes between my anchor and the given corner
    /** @param {NNNodeMorph[]} nodes  */
    select(nodes, corner) {
        const area = new Rectangle(
            Math.min(this.anchor.x, corner.x),
            Math.min(this.anchor.y, corner.y),
            Math.max(this.anchor.x, corner.x),
            Math.max(this.anchor.y, corner.y)
        );
        return nodes.filter(node => node.bounds.intersects(area));
    }
}

class NNFrameMorph extends FrameMorph {
    constructor() {
        super(null);
        this.color = IDE_Morph.prototype.groupColor;
        this.isDraggable = false;

        this.network = null;  // the NeuralNetwork I am showing
        this.nodeMorphs = new Map();  // nodeId -> NNNodeMorph
        this.edges = [];  // NNEdges, in weight order
        this.hangingEdge = null;  // {from, to}: node ids, one of them null

        this.selections = [];  // ids of the selected nodes
        this.selectBox = null;  // while dragging with the shift key

        // Weight labels: all of them, unless there are too many edges for
        // that (or the user says otherwise). Then only those of the edge,
        // or of the edges of the node, under the mouse.
        this.pendingEdits = 0;  // drops whose edits are still on their way
        this.showsLabels = null;  // true or false once the user has chosen
        this.focus = new Set();  // ids of the edges under the mouse
        this.lastHandPosition = null;

        this.shownVersion = null;
        this.shownWeightsVersion = null;
        this.lastWeightsRender = 0;

        // Where the model's (0, 0) is on screen. Not simply my top left
        // corner, because that changes as I grow to fit my nodes.
        this.origin = this.position();

        // How big things are drawn: the zoom of the blocks (in the settings
        // menu) times my own zoom, which zooms in and out of the network
        this.zoom = NNFrameMorph.DEFAULT_ZOOM;
        this.shownScale = null;
    }

    scale() {
        return SyntaxElementMorph.prototype.scale * this.zoom;
    }

    // where a place in the network is on screen, and the other way around
    toScreen(position) {
        return this.origin.add(
            new Point(position.x, position.y).multiplyBy(this.scale())
        );
    }

    toModel(point) {
        const position = point.subtract(this.origin)
            .divideBy(this.scale()).round();
        return {x: position.x, y: position.y};
    }

    // Zoom to the given factor, keeping what is at the given point on
    // screen (by default the middle of what can be seen) where it is
    setZoom(zoom, fixedPoint) {
        const frame = this.scrollFrame,
            point = fixedPoint || (frame ? frame.center() : this.center()),
            clamped = Math.min(NNFrameMorph.MAX_ZOOM,
                Math.max(NNFrameMorph.MIN_ZOOM, zoom)),
            before = this.scale();

        if (clamped === this.zoom) {
            return;
        }
        this.zoom = clamped;
        // the place in the network under that point stays under it
        this.origin = point.subtract(
            point.subtract(this.origin).multiplyBy(this.scale() / before)
        );
        this.rebuild();
        this.keepNodesInView();
    }

    zoomBy(factor, fixedPoint) {
        this.setZoom(this.zoom * factor, fixedPoint);
    }

    // zoom so that all the nodes can be seen, but not beyond 100%
    zoomToFit() {
        const frame = this.scrollFrame,
            nodes = this.network ? Array.from(this.network.nodes.values()) : [];

        if (!frame || !nodes.length) {
            this.setZoom(1);
            return;
        }
        const size = NNNodeMorph.SIZE,
            margin = {left: 30, top: 70, right: 30, bottom: 20},
            left = Math.min(...nodes.map(node => node.position.x)),
            top = Math.min(...nodes.map(node => node.position.y)),
            width = Math.max(...nodes.map(node => node.position.x)) + size - left,
            height = Math.max(...nodes.map(node => node.position.y)) + size - top,
            room = new Point(
                frame.width() - margin.left - margin.right,
                frame.height() - margin.top - margin.bottom
            ),
            zoom = Math.min(room.x / width, room.y / height, 1) /
                SyntaxElementMorph.prototype.scale;

        this.zoom = Math.min(NNFrameMorph.MAX_ZOOM,
            Math.max(NNFrameMorph.MIN_ZOOM, zoom));
        // the network's top left corner at the frame's top left corner
        this.setPosition(frame.position());
        this.origin = frame.position()
            .add(new Point(margin.left, margin.top))
            .subtract(new Point(left, top).multiplyBy(this.scale()));
        this.rebuild();
        frame.adjustScrollBars();
    }

    // private - after zooming: never leave the nodes off to one side,
    // where the scroll bars could not get to them
    keepNodesInView() {
        const frame = this.scrollFrame;

        if (frame) {
            this.adjustBounds();
            frame.adjustScrollBars();
        }
    }

    moveBy(delta) {
        super.moveBy(delta);
        this.origin = this.origin.add(delta);
    }

    setNetwork(network) {
        this.network = network;
        this.selections = [];
        this.showsLabels = null;
        this.focus = new Set();
        this.cancelHangingEdge();
        this.rebuild();
    }

    // the NNManagerMorph I am part of, if any (see NNGraphMorph)
    manager() {
        return this.nnManager || null;
    }

    // Change my network: "change" is a function which makes the change to
    // the network it is given. In the IDE the change becomes an action of
    // the given kind, which can be undone and is shared with collaborators
    // (see NNManagerMorph.editNetwork). On my own it is made right away.
    // Answers a promise of what the function returned (null if it failed).
    edit(type, change) {
        const manager = this.manager();
        let done;

        if (manager) {
            done = manager.editNetwork(type, this.network, change);
        } else {
            try {
                done = Promise.resolve(change(this.network));
            } catch (err) {
                this.showError(err);
                done = Promise.resolve(null);
            }
        }
        return done.then(result => {
            this.rebuild();
            return result;
        });
    }

    // re-create my nodes and edges from the model
    rebuild() {
        const network = this.network;

        this.children.slice().forEach(child => {
            if (child instanceof NNNodeMorph) {
                child.destroy();
            }
        });
        this.nodeMorphs = new Map();
        this.edges = [];
        if (!network) {
            return;
        }

        const scale = this.scale(),
            stacked = new Map();  // stack id -> its nodes, back to front

        network.nodes.forEach(node => {
            const morph = NNNodeMorph.forType(node.type, node.definition);
            morph.nodeId = node.id;
            morph.isTemplate = false;
            morph.isDraggable = true;
            morph.setScale(scale);
            morph.setLabel(
                node.definition ? node.label()
                    : localize(node.typeName()) + ' ' + (node.index || node.id)
            );
            morph.setPosition(this.toScreen(node.position));
            this.add(morph);
            this.nodeMorphs.set(node.id, morph);
            if (node.stack !== null && !stacked.has(node.stack)) {
                stacked.set(node.stack, network.stackMembers(node.stack));
            }
        });
        // the cards of a stack: each one in front of the one before it
        stacked.forEach(members => members.forEach((node, i) => {
            const morph = this.nodeMorphs.get(node.id);
            this.add(morph);  // (to the front)
            morph.setStack(members.length, i === members.length - 1);
        }));
        this.shownScale = scale;
        network.edges.forEach(edge => this.edges.push(new NNEdge(edge.id)));

        if (this.hangingEdge && !network.nodes.has(
            this.hangingEdge.from === null ?
                this.hangingEdge.to : this.hangingEdge.from
        )) {
            this.cancelHangingEdge();
        }
        this.selections = this.selections.filter(id => network.nodes.has(id));
        this.updateHighlights();

        this.shownVersion = network.version;
        this.adjustBounds();
        this.showWeights();
    }

    // private - the selected nodes and their ports are highlighted, and so
    // is the port a hanging edge starts from
    updateHighlights() {
        const edge = this.hangingEdge;

        this.nodeMorphs.forEach((morph, id) => {
            const selected = this.selections.includes(id);
            morph.setSelected(selected);
            if (morph.input) {
                morph.input.setHighlighted(
                    selected || (!!edge && edge.to === id)
                );
            }
            if (morph.output) {
                morph.output.setHighlighted(
                    selected || (!!edge && edge.from === id)
                );
            }
        });
    }

    // private - redraw all of me with the current weights. (Which weights
    // are on screen is noted here rather than in render(), which also runs
    // for a small part of me whenever something on top of me changes.)
    showWeights() {
        this.shownWeightsVersion = this.network.weightsVersion;
        this.lastWeightsRender = Date.now();
        this.rerender();
    }

    // drawing //////////////////////////////////////////////////////////

    render(ctx) {
        FrameMorph.prototype.render.call(this, ctx);
        if (!this.network) {
            return;
        }

        // the labels go on top of all the lines
        const all = this.showsAllLabels(),
            positions = new Map(
                this.network.trainedEdges().map((edge, i) => [edge.id, i + 1])
            );

        this.edges.forEach(edge => this.renderEdge(ctx, edge));
        this.edges.forEach(edge => {
            edge.labelBounds = null;
            if (!all && this.focus.has(edge.id)) {  // stands out
                this.renderEdge(ctx, edge, true);
            }
        });
        this.edges.forEach(edge => {
            if (all || this.focus.has(edge.id)) {
                this.renderEdgeLabel(ctx, edge, positions.get(edge.id));
            }
        });
        if (this.hangingEdge) {
            this.renderHangingEdge(ctx);
        }

        if (this.selectBox) {
            this.renderSelector(ctx, this.selectBox);
        }
    }

    /** @param {CanvasRenderingContext2D} ctx */
    renderSelector(ctx, selector) {
        const anchor = selector.anchor.subtract(this.topLeft());
        const corner = this.world().hand.position().subtract(this.topLeft());
        ctx.strokeStyle = "rgba(255, 255, 200, 1)";
        ctx.fillStyle = "rgba(255, 255, 200, .5)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(anchor.x, anchor.y);
        ctx.lineTo(anchor.x, corner.y);
        ctx.lineTo(corner.x, corner.y);
        ctx.lineTo(corner.x, anchor.y);
        ctx.lineTo(anchor.x, anchor.y);
        ctx.fill();
        ctx.stroke();
    }

    // private - where an edge starts and ends, in my own coordinates
    endpoints(model) {
        const from = this.nodeMorphs.get(model.from),
            to = this.nodeMorphs.get(model.to);

        if (!from || !to) {
            return null;
        }
        return [
            from.output.center().subtract(this.position()),
            to.input.center().subtract(this.position())
        ];
    }

    showsAllLabels() {
        // (zoomed out, the labels would cover the network)
        return this.showsLabels === null ?
            this.edges.length <= NNFrameMorph.MOST_LABELS &&
                this.scale() >= 0.6
            : this.showsLabels;
    }

    // private - which edges the mouse is pointing out: the one it is on,
    // or those of the node it is on. Answers whether that has changed.
    updateFocus() {
        const world = this.world(),
            hand = world ? world.hand.position() : null,
            focus = new Set();

        if (!hand || this.showsAllLabels()) {
            const had = this.focus.size > 0;
            this.focus = focus;
            this.lastHandPosition = null;
            return had;
        }
        if (this.lastHandPosition && hand.eq(this.lastHandPosition)) {
            return false;
        }
        this.lastHandPosition = hand;

        const top = world.hand.children.length ? null : world.topMorphAt(hand),
            node = top instanceof NNNodeMorph ?
                top : (top ? top.parentThatIsA(NNNodeMorph) : null);

        if (node && node.parent === this) {
            this.network.edges.forEach(edge => {
                if (edge.from === node.nodeId || edge.to === node.nodeId) {
                    focus.add(edge.id);
                }
            });
        } else if (top === this) {
            const edge = this.edgeAt(hand);
            if (edge) {
                focus.add(edge.id);
            }
        }

        const changed = focus.size !== this.focus.size ||
            Array.from(focus).some(id => !this.focus.has(id));
        this.focus = focus;
        return changed;
    }

    renderEdge(ctx, edge, standsOut) {
        const model = this.network.edges.get(edge.id),
            ends = model ? this.endpoints(model) : null;

        if (!ends) {
            return;
        }

        const [start, end] = ends,
            weight = model.weight,
            // the sign picks the color and the magnitude the width, so
            // that training is visible as it runs
            color = (weight < 0 ?
                NNFrameMorph.NEGATIVE_COLOR : NNFrameMorph.POSITIVE_COLOR
            ).toString(),
            // (thinner when zoomed out, but not too thin to see)
            scale = Math.max(0.35, Math.min(this.scale(), 2)),
            width = (1.5 + Math.min(Math.abs(weight) || 0, 3) * 2 +
                (standsOut ? 2 : 0)) * scale,
            angle = Math.atan2(end.y - start.y, end.x - start.x),
            head = (8 * scale) + width,
            tip = new Point(
                end.x - Math.cos(angle) * 6 * this.scale(),
                end.y - Math.sin(angle) * 6 * this.scale()
            );

        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        if (model.fixed) {  // not trained: a dashed line
            ctx.setLineDash([2, 3 + width * 1.5]);
        }
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(
            tip.x - Math.cos(angle) * head * 0.8,
            tip.y - Math.sin(angle) * head * 0.8
        );
        ctx.stroke();
        ctx.setLineDash([]);

        // arrowhead at the target end
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(
            tip.x - Math.cos(angle - 0.4) * head,
            tip.y - Math.sin(angle - 0.4) * head
        );
        ctx.lineTo(
            tip.x - Math.cos(angle + 0.4) * head,
            tip.y - Math.sin(angle + 0.4) * head
        );
        ctx.closePath();
        ctx.fill();
    }

    renderEdgeLabel(ctx, edge, position) {
        // "#3: 0.42" - the edge's place in the weight order and its weight
        // ("fixed: 1.00" for an edge which is not trained and so has no
        // place). Sits nearer the source than the middle, where crossing
        // edges of fully connected layers would cover each other's labels.
        const model = this.network.edges.get(edge.id),
            ends = model ? this.endpoints(model) : null;

        edge.labelBounds = null;
        if (!ends) {
            return;
        }

        const [start, end] = ends,
            text = (model.fixed ? localize('fixed') : '#' + position) + ': ' +
                NNFrameMorph.formatWeight(model.weight),
            fontSize = Math.max(9, 11 * Math.min(this.scale(), 2)),
            center = new Point(
                start.x + (end.x - start.x) * NNFrameMorph.LABEL_PLACE,
                start.y + (end.y - start.y) * NNFrameMorph.LABEL_PLACE
            );

        ctx.font = 'bold ' + fontSize + 'px sans-serif';
        const width = ctx.measureText(text).width + 8,
            height = fontSize + 6,
            left = Math.round(center.x - width / 2),
            top = Math.round(center.y - height / 2);

        ctx.fillStyle = IDE_Morph.prototype.groupColor.toString();
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.rect(left, top, width, height);
        ctx.fill();
        ctx.fillStyle = IDE_Morph.prototype.buttonLabelColor.toString();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, center.x, center.y + 1);

        edge.labelBounds = {left, top, right: left + width, bottom: top + height};
    }

    renderHangingEdge(ctx) {
        const edge = this.hangingEdge,
            from = this.nodeMorphs.get(edge.from),
            to = this.nodeMorphs.get(edge.to),
            hand = this.world() ? this.world().hand.position() : null;

        if (!hand || (!from && !to)) {
            return;
        }
        const start = (from ? from.output.center() : hand)
                .subtract(this.position()),
            end = (to ? to.input.center() : hand).subtract(this.position());

        ctx.strokeStyle = IDE_Morph.prototype.buttonLabelColor.toString();
        ctx.lineWidth = Math.max(1.5, 3 * this.scale());
        ctx.lineCap = 'round';
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    static formatWeight(weight) {
        const text = (+weight).toFixed(2);
        return text === '-0.00' ? '0.00' : text;
    }

    // rerender on model change, while a hanging edge or a dragged node
    // follows the mouse, and at most ~10 times a second while a script
    // is changing the weights
    step() {
        if (!this.network) {
            return;
        }
        const world = this.world(),
            held = world ? world.hand.children[0] : null,
            isDragging = held instanceof NNNodeGroupMorph ||
                (held instanceof NNNodeMorph && held.nodeId !== null),
            // (a node which has just been dropped stays where it is until
            // its move has been made)
            isBusy = isDragging || this.pendingEdits > 0;

        if (this.selectBox && world && world.hand.mouseButton !== 'left') {
            this.finishSelection();  // let go somewhere else
        }
        if ((this.network.version !== this.shownVersion ||
                this.scale() !== this.shownScale) && !isBusy) {
            this.rebuild();
        } else if (this.hangingEdge || isDragging || this.selectBox ||
                this.updateFocus()) {
            this.rerender();
        } else if (this.network.weightsVersion !== this.shownWeightsVersion &&
                Date.now() - this.lastWeightsRender >= 100) {
            this.showWeights();
        }
    }

    // nodes ////////////////////////////////////////////////////////////

    wantsDropOf(aMorph) {
        return (aMorph instanceof NNNodeMorph ||
            aMorph instanceof NNNodeGroupMorph) && !!this.network;
    }

    reactToDropOf(aMorph) {
        const placeOf = morph => this.toModel(morph.position());
        let done;

        // (Until the edit has been made the dropped nodes stay where they
        // were dropped, see step())
        this.pendingEdits += 1;
        if (aMorph instanceof NNNodeGroupMorph) {  // the selected nodes
            const places = aMorph.nodes().map(morph => {
                this.add(morph);  // back from the group
                return [morph.nodeId, placeOf(morph)];
            });
            aMorph.destroy();
            done = this.edit('setNNNodePosition', network =>
                places.forEach(([id, place]) => network.moveNode(id, place))
            );
        } else if (aMorph.nodeId === null) {  // fresh from the palette
            const place = placeOf(aMorph);
            done = this.edit('addNNNode', network =>
                network.addNode(aMorph.nodeType, place, aMorph.definition)
            );
        } else {
            const place = placeOf(aMorph);
            done = this.edit('setNNNodePosition', network =>
                network.moveNode(aMorph.nodeId, place)
            );
        }
        const finish = () => {
            this.pendingEdits -= 1;
            this.rebuild();
        };
        return done.then(finish, finish);
    }

    // edges ////////////////////////////////////////////////////////////

    // Click-to-connect: click an output port and then an input port, or
    // the other way around.
    clickedPort(side, nodeId) {
        const edge = this.hangingEdge;

        if (!edge || edge[side] !== null) {  // start (over) from this port
            this.hangingEdge = {from: null, to: null};
            this.hangingEdge[side] = nodeId;
            if (this.world()) {
                this.world().keyboardFocus = this;  // for the escape key
            }
            this.updateHighlights();
            this.rerender();
            return;
        }

        edge[side] = nodeId;
        this.cancelHangingEdge();
        return this.edit('addNNEdges', network =>
            network.addEdge(edge.from, edge.to)
        );
    }

    cancelHangingEdge() {
        const world = this.world();
        if (world && world.keyboardFocus === this) {
            world.keyboardFocus = null;
        }
        if (this.hangingEdge) {
            this.hangingEdge = null;
            this.updateHighlights();
            this.rerender();
        }
    }

    // selecting ////////////////////////////////////////////////////////

    // Shift-drag on the empty canvas (see NNGraphMorph) adds the nodes
    // inside the dragged box to the selection, shift-click on a node adds
    // or removes that one, and a click on the empty canvas deselects all.
    // What can be done with the selected nodes is in selectionMenu().
    prepareSelectionMorph(pos) {
        this.selectBox = new NNSelectBox(pos);
        this.rerender();
    }

    finishSelection() {
        const world = this.world(),
            box = this.selectBox;

        this.selectBox = null;
        if (box && world) {
            this.select(this.selections.concat(
                box.select(
                    Array.from(this.nodeMorphs.values()),
                    world.hand.position()
                ).map(morph => morph.nodeId)
            ));
        }
        this.rerender();
    }

    // make the nodes with the given ids the selection
    // (a stack is selected as a whole)
    select(ids) {
        const network = this.network;
        this.selections = (network ? network.withStacks(ids) : [])
            .filter(id => this.nodeMorphs.has(id));
        this.updateHighlights();
    }

    toggleSelection(nodeId) {
        const stack = this.network.withStacks([nodeId]);
        this.select(
            this.selections.includes(nodeId) ?
                this.selections.filter(id => !stack.includes(id))
                : this.selections.concat(stack)
        );
    }

    // "duplicate", "connect densely" and "delete" for the selected nodes
    selectionMenu() {
        const menu = new MenuMorph(this);
        this.addSelectionItems(menu);
        menu.addLine();
        menu.addItem('deselect', () => this.select([]));
        return menu;
    }

    addSelectionItems(menu) {
        const count = this.selections.length,
            nodes = count === 1 ?
                localize('node') : count + ' ' + localize('nodes'),
            item = (label, action) => menu.addItem(
                label,
                action,
                null, null, null, null, null, null,
                true  // verbatim
            );

        item(
            localize('duplicate') + ' ' + nodes,
            () => this.duplicate(this.selections)
        );
        item(
            localize('connect') + ' ' + nodes + ' ' + localize('densely'),
            () => this.connectDensely(this.selections)
        );
        item(
            localize('disconnect') + ' ' + nodes,
            () => this.disconnect(this.selections)
        );
        const stacks = new Set(this.selections.map(id =>
            this.network.nodes.get(id).stack
        ));
        if (count > 1 && (stacks.size > 1 || stacks.has(null))) {
            item(
                localize('stack') + ' ' + nodes,
                () => this.stack(this.selections)
            );
        }
        if (Array.from(stacks).some(stack => stack !== null)) {
            item(localize('unstack'), () => this.unstack(this.selections));
        }
        item(
            localize('delete') + ' ' + nodes,
            () => this.removeNodes(this.selections)
        );
    }

    // Put the given nodes on a stack: they stay where the one highest up
    // is, and are dragged and selected together
    stack(ids) {
        return this.edit('stackNNNodes', network => network.stackNodes(ids))
            .then(() => this.select(ids));
    }

    // lay out the nodes of the stacks of the given nodes in columns
    unstack(ids) {
        return this.edit('unstackNNNodes', network =>
            network.unstackNodes(ids, NNNodeMorph.SIZE + 20)
        );
    }

    // Remove the connections among the given nodes (all of them, if it is
    // a single node)
    disconnect(ids) {
        return this.edit('deleteNNEdges', network => network.disconnect(ids))
            .then(edges => this.say(
                !edges ? null
                    : edges.length ?
                        localize('Removed connections:') + ' ' + edges.length
                        : localize(
                            ids.length === 1 ? 'This node is not connected'
                                : 'These nodes are not connected to each other'
                        )
            ));
    }

    // Arrange all the nodes in columns, layer by layer, starting in my
    // top left corner
    cleanUp() {
        const frame = this.parent instanceof ScrollFrameMorph ?
                this.parent : null,
            size = NNNodeMorph.SIZE,
            metrics = {size, left: 40, top: 60},
            layers = this.network.layers(),
            // the gap between so many nodes which makes them fit the room
            gap = (room, count, most, least) => count < 2 ? most : Math.max(
                least,
                Math.min(most, Math.floor((room - count * size) / (count - 1)))
            );

        if (frame) {
            // closer together, if that is what it takes to see them all
            // (at this zoom)
            const scale = this.scale(),
                tallest = Math.max(0, ...this.network.layersKeepingStacks()
                    .map(layer => this.network.stackedItems(layer).length));
            metrics.columnGap = gap(
                frame.width() / scale - 80,
                layers.length,
                150,
                70
            );
            metrics.rowGap = gap(frame.height() / scale - 100, tallest, 30, 10);
        }
        return this.edit('cleanUpNN', network => network.arrange(metrics))
            .then(() => this.scrollToStart());
    }

    // private
    scrollToStart() {
        const frame = this.parent instanceof ScrollFrameMorph ?
            this.parent : null;

        if (frame) {
            this.setPosition(frame.position());
            this.origin = this.position();
            this.rebuild();
            frame.adjustScrollBars();
        }
    }

    // Copy the given nodes together with the edges among them. The copies
    // go below the originals, in the same columns, and become the
    // selection.
    duplicate(ids) {
        const nodes = ids.map(id => this.network.nodes.get(id))
                .filter(node => node),
            tops = nodes.map(node => node.position.y),
            offset = {
                x: 0,
                y: Math.max(...tops) - Math.min(...tops) + NNNodeMorph.SIZE + 20
            };

        if (!nodes.length) {
            return Promise.resolve();
        }
        return this.edit('duplicateNNNodes', network =>
            network.duplicateNodes(ids, offset)
        ).then(copies => {
            if (copies) {
                this.select(copies.map(node => node.id));
            }
        });
    }

    // Connect every one of the given nodes to every one in the next column
    connectDensely(ids) {
        return this.edit('addNNEdges', network =>
            network.connectDensely(ids, NNNodeMorph.SIZE / 2)
        ).then(edges => this.say(
            !edges ? null
                : edges.length ?
                    localize('New connections:') + ' ' + edges.length
                    : localize(
                        'Nothing to connect.\nSelect the nodes of two or more ' +
                        'columns to connect\neach column to the next one.'
                    )
        ));
    }

    removeNodes(ids) {
        this.select(this.selections.filter(id => !ids.includes(id)));
        return this.edit('removeNNNode', network =>
            ids.forEach(id => network.removeNode(id))
        );
    }

    // private - a short message
    say(text) {
        const ide = this.parentThatIsA(IDE_Morph);
        if (ide && text) {
            ide.showMessage(text, 3);
        }
    }

    processKeyDown(event) {
        if (event.key === 'Escape' || event.keyCode === 27) {
            this.cancelHangingEdge();
        }
    }

    // private - the edge whose weight label is at the given position
    edgeLabelAt(position) {
        const point = position.subtract(this.position());
        return this.edges.find(edge => {
            const box = edge.labelBounds;
            return box && point.x >= box.left && point.x <= box.right &&
                point.y >= box.top && point.y <= box.bottom;
        }) || null;
    }

    // The ports of the nodes come first: in a stack a little of each one
    // is behind the next node, and a port is small to click on
    topMorphAt(point) {
        if (!this.isVisible) {
            return null;
        }
        for (let i = this.children.length - 1; i >= 0; i -= 1) {
            const morph = this.children[i];
            if (morph instanceof NNNodeMorph && morph.isVisible) {
                for (const port of [morph.output, morph.input]) {
                    if (port && port.center().distanceTo(point) <=
                            port.width() / 2 + 1) {
                        return port;
                    }
                }
            }
        }
        return super.topMorphAt(point);
    }

    // the edge whose label or line is at the given position (if any)
    edgeAt(position) {
        const point = position.subtract(this.position());
        return this.edgeLabelAt(position) || this.edges.find(edge => {
            const model = this.network.edges.get(edge.id),
                ends = model ? this.endpoints(model) : null;
            return ends &&
                NNFrameMorph.distanceToSegment(point, ends[0], ends[1]) < 6;
        }) || null;
    }

    static distanceToSegment(point, start, end) {
        const dx = end.x - start.x,
            dy = end.y - start.y,
            lengthSquared = dx * dx + dy * dy,
            t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
                ((point.x - start.x) * dx + (point.y - start.y) * dy) /
                    lengthSquared
            ));
        return Math.hypot(
            point.x - (start.x + t * dx),
            point.y - (start.y + t * dy)
        );
    }

    mouseClickLeft(position) {
        if (this.hangingEdge) {  // a click on the empty canvas cancels it
            this.cancelHangingEdge();
            return;
        }
        if (this.selectBox) {
            this.finishSelection();
            return;
        }
        if (this.selections.length) {  // and so is the selection
            this.select([]);
        }
        // click an edge label to type a new weight
        const edge = this.edgeLabelAt(position);
        if (edge) {
            this.promptWeight(edge.id);
        }
    }

    promptWeight(edgeId) {
        const network = this.network,
            model = network.edges.get(edgeId);

        if (!model) {
            return;
        }
        new DialogBoxMorph(null, value => {
            this.edit('setNNEdgeWeight', network =>
                network.setEdgeWeight(edgeId, value)
            );
        }).withKey('nnEdgeWeight').prompt(
            localize('Weight') + (model.fixed ?
                '' : ' #' + network.edgePosition(edgeId)),
            String(model.weight),
            this.world()
        );
    }

    userMenu() {
        const world = this.world(),
            edge = world && this.network ?
                this.edgeAt(world.hand.position()) : null;

        if (!this.network) {
            return null;
        }
        if (!edge) {
            const menu = this.selections.length ?
                this.selectionMenu() : new MenuMorph(this);
            if (this.selections.length) {
                menu.addLine();
            }
            menu.addItem(
                'clean up',
                () => this.cleanUp(),
                'arrange the nodes\nin layers'
            );
            if (this.showsAllLabels()) {
                menu.addItem(
                    'hide weights',
                    () => this.setShowsLabels(false),
                    'only show the weights of the\nconnection or node under the mouse'
                );
            } else {
                menu.addItem(
                    'show all weights',
                    () => this.setShowsLabels(true)
                );
            }
            return menu;
        }
        const menu = new MenuMorph(this),
            model = this.network.edges.get(edge.id);

        menu.addItem('set weight...', () => this.promptWeight(edge.id));
        if (model.fixed) {
            menu.addItem(
                'train weight',
                () => this.edit('setNNEdgeWeight', network =>
                    network.setEdgeFixed(edge.id, false)
                ),
                'make this weight one of the\nweights of the network again'
            );
        } else {
            menu.addItem(
                'fix weight',
                () => this.edit('setNNEdgeWeight', network =>
                    network.setEdgeFixed(edge.id, true)
                ),
                'keep this weight as it is:\nit is no longer one of the\nweights of the network'
            );
            menu.addItem(
                'fix weight at 1',
                () => this.edit('setNNEdgeWeight', network => {
                    network.setEdgeWeight(edge.id, 1);
                    network.setEdgeFixed(edge.id, true);
                }),
                'pass the value on as it is'
            );
        }
        menu.addItem('delete', () =>
            this.edit('deleteNNEdges', network => network.removeEdge(edge.id))
        );
        return menu;
    }

    setShowsLabels(showsLabels) {
        this.showsLabels = showsLabels;
        this.focus = new Set();
        this.lastHandPosition = null;
        this.rerender();
    }

    showError(err) {
        const ide = this.parentThatIsA(IDE_Morph);
        if (ide) {
            ide.showMessage(err.message, 3);
        }
    }
}

NNFrameMorph.POSITIVE_COLOR = new Color(60, 140, 235);
NNFrameMorph.NEGATIVE_COLOR = new Color(225, 85, 60);
NNFrameMorph.LABEL_PLACE = 0.35;  // along the edge: 0 = source, 1 = target
// with more edges than this, the weight labels would cover each other
NNFrameMorph.MOST_LABELS = 20;
NNFrameMorph.MIN_ZOOM = 0.04;  // a column of 100 nodes fits in
NNFrameMorph.MAX_ZOOM = 2;
NNFrameMorph.DEFAULT_ZOOM = 0.6;  // (a network of a few layers fits in)

class NNNameMorph extends PushButtonMorph {
    constructor(callback) {
        super(null, callback, "Neural Network 1 ▼");
        this.color = IDE_Morph.prototype.tabColors[0];
        this.highlightColor = IDE_Morph.prototype.tabColors[0];
        this.pressColor = IDE_Morph.prototype.tabColors[0];
        this.labelColor = IDE_Morph.prototype.buttonLabelColor;
        this.labelShadowOffset = new Point(0, 0);
        this.createLabel();
        this.fixLayout();
        this.rerender();
    }

    setName(name) {
        const label = name + ' ▼';
        if (label !== this.labelString) {
            this.labelString = label;
            this.createLabel();
            this.fixLayout();
            this.rerender();
        }
    }

    render(ctx) {
        this.drawOutline(ctx);
        this.drawBackground(ctx, this.pressColor);
        this.drawEdges(
            ctx,
            this.pressColor,
            this.pressColor.darker(this.contrast),
            this.pressColor.lighter(this.contrast),
        );
    }
}

class NNGraphMorph extends ScrollFrameMorph {
    constructor(manager) {
        const contents = new NNFrameMorph();
        super(contents);
        contents.scrollFrame = this;
        contents.nnManager = manager;
        this.canvas = contents;
        this.acceptsDrops = false;
        this.padding = 40;

        // lists all networks, plus new, rename and delete
        this.title = new NNNameMorph(() => manager.networkMenu());
        this.add(this.title);

        // what to do with the selected nodes; only there if there are any
        this.selection = new NNNameMorph(() =>
            contents.selectionMenu().popUpAtHand(this.world())
        );
        this.selection.hide();
        this.add(this.selection);

        // undo and redo for the edits made here
        const button = (symbol, action, hint) => {
            const morph = new PushButtonMorph(
                null,
                action,
                symbol ? new SymbolMorph(symbol, 12) : ''
            );
            morph.alpha = 0.6;
            morph.padding = 4;
            morph.edge = 0;
            morph.hint = hint;
            morph.labelShadowColor = new Color(140, 140, 140);
            morph.fixLayout();
            morph.hide();
            this.add(morph);
            return morph;
        };
        this.undoButton = button(
            'turnBack',
            () => manager.undo(),
            'undo the last change\nto the networks'
        );
        this.redoButton = button(
            'turnForward',
            () => manager.redo(),
            'redo the last\nundone change'
        );

        // zooming in and out; the zoom is shown between the buttons, and
        // clicking it zooms to fit the network in
        const zoomButton = (label, action, hint) => {
            const morph = button(null, action, hint);
            morph.labelString = label;
            morph.fontSize = 13;
            morph.createLabel();
            morph.fixLayout();
            morph.show();
            return morph;
        };
        this.zoomOutButton = zoomButton(
            '\u2212',
            () => contents.zoomBy(1 / 1.25),
            'zoom out\n(or scroll with ctrl held down)'
        );
        this.zoomLabel = zoomButton(
            '100%',
            () => contents.zoomToFit(),
            'zoom to fit the network'
        );
        this.zoomInButton = zoomButton(
            '+',
            () => contents.zoomBy(1.25),
            'zoom in\n(or scroll with ctrl held down)'
        );

        // shown while collaborating
        this.notice = new StringMorph(
            localize('Changes made here are shared. Weights changed by scripts are not.'),
            11,
            null,
            false,
            true
        );
        this.notice.setColor(IDE_Morph.prototype.buttonLabelColor);
        this.notice.hide();
        this.add(this.notice);
    }

    fixLayout() {
        this.title.setCenter(this.center());
        this.title.setTop(this.top() + 12);
        this.selection.setPosition(
            new Point(this.title.right() + 8, this.title.top())
        );
        this.notice.setCenter(this.center());
        this.notice.setTop(this.title.bottom() + 4);
        this.redoButton.setPosition(new Point(
            this.right() - this.redoButton.width() - 16,
            this.top() + 12
        ));
        this.undoButton.setPosition(new Point(
            this.redoButton.left() - this.undoButton.width() - 4,
            this.top() + 12
        ));
        this.layoutZoomButtons();
    }

    // private - bottom right, above the scroll bar
    layoutZoomButtons() {
        const bottom = this.bottom() - 22;
        let right = this.right() - 22;

        [this.zoomInButton, this.zoomLabel, this.zoomOutButton].forEach(morph => {
            morph.setPosition(new Point(
                right - morph.width(),
                bottom - morph.height()
            ));
            right = morph.left() - 3;
        });
    }

    // show the zoom (the editor's own: 100% is the size of the blocks)
    updateZoom() {
        const text = Math.round(this.canvas.zoom * 100) + '%';

        if (text !== this.zoomLabel.labelString) {
            this.zoomLabel.labelString = text;
            this.zoomLabel.createLabel();
            this.zoomLabel.fixLayout();
            this.layoutZoomButtons();
            this.zoomLabel.rerender();
        }
    }

    mouseScroll(y, x) {
        const hand = this.world() ? this.world().hand : null;

        if (hand && hand.isZoomScroll) {
            this.canvas.zoomBy(Math.pow(1.1, y || 0), hand.position());
        } else {
            super.mouseScroll(y, x);
        }
    }

    // the undo and redo buttons are there when there is something to do
    updateUndo() {
        const owner = ActionManager.NN_OWNER;

        if (!!SnapUndo.canUndo(owner) !== this.undoButton.isVisible) {
            this.undoButton.toggleVisibility();
        }
        if (!!SnapUndo.canRedo(owner) !== this.redoButton.isVisible) {
            this.redoButton.toggleVisibility();
        }
    }

    // show how many nodes are selected, if any
    updateSelection() {
        const count = this.canvas.selections.length;

        if ((count > 0) !== this.selection.isVisible) {
            this.selection.toggleVisibility();
        }
        if (count > 0) {
            this.selection.setName(count + ' ' + localize('selected'));
        }
    }

    mouseDownLeft(pos) {
        const world = this.world();

        if (!world.hand.isShiftDown) {
            super.mouseDownLeft(pos);
        } else if (world.hand.morphAtPointer() === this.contents) {
            // on the empty canvas (shift-click on a node selects just it)
            this.contents.prepareSelectionMorph(pos);
        }
    }
}

class NNCreateNodeButton extends PushButtonMorph {
    constructor(target, callback) {
        super(target, callback, "Make A Node");
        this.labelShadowColor = CLEAR;
        this.fixLayout();
        this.rerender();
    }
}

class NNPaletteMorph extends ScrollFrameMorph {
    constructor(manager) {
        super();
        this.manager = manager;
        this.nodes = [];
        this.createButton = null;
        this.nodeScale = 1;  // see updateScale()

        this.acceptsDrops = false;
        this.contents.acceptsDrops = false;

        // dropping a node here deletes it
        this.contents.wantsDropOf = (aMorph) =>
            aMorph instanceof NNNodeMorph || aMorph instanceof NNNodeGroupMorph;

        this.contents.reactToDropOf = (droppedMorph) => {
            if (!this.contents.wantsDropOf(droppedMorph)) {
                throw new Error(
                    "nnpalette should only accept NNNodeMorph drops",
                );
            }
            droppedMorph.remove();
        };

        this.rebuild();
    }

    // Input, Output, the built-in nodes, then the project's custom node
    // types and the "Make A Node" button
    rebuild() {
        const workspace = this.manager.workspace();

        this.nodes.forEach(node => node.destroy());
        if (this.createButton) {
            this.createButton.destroy();
        }

        this.inputNode = new NNInputNodeMorph();
        this.outputNode = new NNOutputNodeMorph();
        this.nodes = [
            this.inputNode,
            this.outputNode,
            new NNNodeMorph("sum"),
            new NNNodeMorph("relu"),
            new NNNodeMorph("sigmoid"),
        ].concat(
            (workspace ? workspace.definitions : []).map(definition =>
                new NNNodeMorph("custom", definition)
            )
        );
        this.nodes.forEach(node => {
            node.nnManager = this.manager;  // (the copies dragged out, too)
            node.setScale(this.nodeScale);
            this.addContents(node);
        });

        this.createButton = new NNCreateNodeButton(this, this.openNodeCreator);
        this.addContents(this.createButton);
        this.fixLayout();
    }

    openNodeCreator() {
        this.manager.makeNode();
    }

    // My nodes are as big as those on the canvas, as far as they fit in
    // and can still be read (a node dragged out of me takes the canvas's
    // size exactly, see NNNodeMorph.reactToTemplateCopy)
    updateScale() {
        const canvas = this.manager.graph.canvas,
            most = Math.max(
                NNPaletteMorph.MIN_SCALE,
                (this.height() - 24) / NNNodeMorph.SIZE
            ),
            scale = Math.min(most,
                Math.max(NNPaletteMorph.MIN_SCALE, canvas.scale()));

        if (Math.abs(scale - this.nodeScale) > 0.001) {
            this.nodeScale = scale;
            this.nodes.forEach(node => node.setScale(scale));
            this.fixLayout();
        }
    }

    fixLayout() {
        const origin = this.position(),
            button = this.createButton,
            // the gap closes up (to a point) to keep the button in view
            room = this.width() - (button ? button.width() : 0) -
                this.nodes.length * NNNodeMorph.SIZE * this.nodeScale,
            gap = Math.max(12, Math.min(37,
                Math.floor(room / (this.nodes.length + 2))
            ));
        let left = origin.x + gap;

        this.contents.setPosition(origin);  // scroll back to the start

        this.nodes.forEach(node => {
            node.fixLayout();
            node.setPosition(new Point(
                left,
                origin.y + Math.max(4, (this.height() - node.height()) / 2)
            ));
            node.fixLayout();
            left = node.right() + gap;
        });
        if (button) {
            button.setPosition(new Point(
                left,
                origin.y + Math.max(4, (this.height() - button.height()) / 2)
            ));
        }
        // scrolls horizontally once it overflows
        this.contents.adjustBounds();
    }
}

NNPaletteMorph.MIN_SCALE = 0.5;  // (smaller would be hard to read)

class NNManagerMorph extends Morph {
    constructor(ide) {
        super();
        this.ide = ide;
        this.network = null;  // the one shown on the canvas
        this.shownWorkspace = null;
        this.shownWorkspaceVersion = null;

        this.graph = new NNGraphMorph(this);
        this.palette = new NNPaletteMorph(this);
        this.color = IDE_Morph.prototype.backgroundColor;
        this.add(this.graph);
        this.add(this.palette);
        this.acceptsDrops = false;
    }

    fixLayout() {
        const width = this.width();
        const height = this.height();
        const bottom = this.bottom();
        const top = this.top();

        this.graph.setPosition(this.position());
        this.graph.setWidth(width);
        this.graph.setHeight(height * (5 / 6) - 0.5);
        this.graph.setTop(top);
        this.graph.setColor(IDE_Morph.prototype.groupColor);
        this.graph.fixLayout();
        this.graph.canvas.adjustBounds();

        this.palette.setPosition(this.position());
        this.palette.setWidth(width);
        this.palette.setHeight(height * (1 / 6));
        this.palette.setBottom(bottom);
        this.palette.setColor(SpriteMorph.prototype.paletteColor);
        this.palette.fixLayout();

        this.refresh();
    }

    // the model ////////////////////////////////////////////////////////

    workspace() {
        return this.ide && this.ide.stage ? this.ide.stage.nnWorkspace : null;
    }

    currentNetwork() {
        const workspace = this.workspace();
        if (!workspace) {
            return null;
        }
        if (!workspace.networks.includes(this.network)) {
            this.network = workspace.networks[0];
        }
        return this.network;
    }

    selectNetwork(network) {
        this.network = network;
        this.refresh();
    }

    // bring everything in line with the model; cheap when nothing changed
    refresh() {
        const workspace = this.workspace(),
            network = this.currentNetwork();

        if (!workspace) {
            return;
        }
        if (workspace !== this.shownWorkspace ||
                workspace.version !== this.shownWorkspaceVersion) {
            this.shownWorkspace = workspace;
            this.shownWorkspaceVersion = workspace.version;
            this.palette.rebuild();
            // the network names in the blocks' dropdowns
            this.ide.flushBlocksCache('nn');
            if (this.ide.currentCategory === 'nn') {
                this.ide.refreshPalette();
            }
        }
        this.graph.title.setName(network.name);
        this.graph.updateSelection();
        this.graph.updateUndo();
        this.graph.updateZoom();
        this.palette.updateScale();
        // (only when it changes: showing and hiding redraw the canvas)
        if (SnapActions.isCollaborating() !== this.graph.notice.isVisible) {
            this.graph.notice.toggleVisibility();
        }
        this.graph.fixLayout();
        if (this.graph.canvas.network !== network) {
            this.graph.canvas.setNetwork(network);
        }
    }

    step() {
        this.refresh();
    }

    showError(err) {
        this.ide.showMessage(err.message, 3);
    }

    // show the weights inside a node as a table
    showNodeWeights(nodeId, name) {
        const node = this.currentNetwork().nodes.get(nodeId),
            weights = node ? node.weights.get(name) : null;

        if (!weights) {
            return;
        }
        // in the shape the node's script gets them in (one number: a list
        // of one)
        const shaped = new List(weights.values()).reshape(
            new List(weights.shape.length ? weights.shape : [1])
        );
        new TableDialogMorph(shaped).popUp(this.ide.world());
    }

    // private - ask for a line of text
    ask(title, initial, callback, key) {
        new DialogBoxMorph(null, callback).withKey(key).prompt(
            title,
            String(initial),
            this.ide.world()
        );
    }

    // networks /////////////////////////////////////////////////////////

    networkMenu() {
        const menu = new MenuMorph(this),
            current = this.currentNetwork();

        this.workspace().networks.forEach(network => {
            menu.addItem(
                (network === current ? '✓ ' : '    ') + network.name,
                () => this.selectNetwork(network),
                null, null, null, null, null, null,
                true  // verbatim
            );
        });
        menu.addLine();
        menu.addItem('new network...', 'newNetwork');
        menu.addItem('rename...', 'renameNetwork');
        menu.addItem(
            'clean up',
            () => this.graph.canvas.cleanUp(),
            'arrange the nodes\nin layers'
        );
        menu.addItem(
            'compile to a block...',
            'compileNetwork',
            'make a custom block which does\nwhat this network does now,\nto use or share without it'
        );
        menu.addItem('delete', 'deleteNetwork');
        menu.popUpAtHand(this.ide.world());
    }

    // edits ////////////////////////////////////////////////////////////
    //
    // Every edit made here is an action (see actions-ext.js): a list of
    // operations on the networks and node types as plain data, together
    // with the operations which undo them (NNWorkspace.applyOps).

    // private - answers a promise of whether the action was made
    submit(type, ops, inverse) {
        if (!this.ide.sockets.isConnected()) {  // (as for any other edit)
            this.showError(
                new Error(localize('Cannot edit projects while disconnected.'))
            );
            return Promise.resolve(false);
        }
        return SnapActions[type](ops, inverse).then(
            () => true,
            err => {  // e.g. while disconnected
                this.showError(err);
                return false;
            }
        );
    }

    // Change a network: "change" is a function which makes the change to
    // the network it is given, a copy. What it has changed is made into an
    // action of the given kind. Answers a promise of what the function
    // returned, or null if the change could not be made.
    editNetwork(type, network, change) {
        let copy, result;

        try {
            copy = network.copy();
            result = change(copy);
        } catch (err) {
            this.showError(err);
            return Promise.resolve(null);
        }
        const before = network.snapshot(),
            after = copy.snapshot(),
            patch = NeuralNetwork.diff(before, after);

        if (!patch) {  // nothing to do
            return Promise.resolve(result === undefined ? true : result);
        }
        return this.submit(
            type,
            [['patch', network.name, patch]],
            [['patch', network.name, NeuralNetwork.diff(after, before)]]
        ).then(made => made ? (result === undefined ? true : result) : null);
    }

    // called when an action has changed the networks or node types
    edited(ops, isMine) {
        const workspace = this.workspace();

        if (isMine) {  // show what has changed (also when undoing)
            const names = ops.map(([kind, ...args]) =>
                    kind === 'patch' ? args[0]
                        : kind === 'addNetwork' ? args[1].name
                            : kind === 'renameNetwork' ? args[1] : null
                ).filter(name => workspace.getNetwork(name));
            if (names.length) {
                this.network = workspace.getNetwork(names[names.length - 1]);
            }
        }
        this.refresh();
        // (right away rather than at the next step, for whoever is waiting
        // for the action)
        const canvas = this.graph.canvas;
        if (canvas.network.version !== canvas.shownVersion &&
                !canvas.pendingEdits) {
            canvas.rebuild();
        }
    }

    undo() {
        return SnapUndo.undo(ActionManager.NN_OWNER);
    }

    redo() {
        return SnapUndo.redo(ActionManager.NN_OWNER);
    }

    newNetwork() {
        const workspace = this.workspace();
        this.ask(
            'Network name',
            workspace.uniqueName(
                'Neural Network ' + (workspace.networks.length + 1),
                workspace.networkNames()
            ),
            name => {
                name = name.trim();
                if (name) {
                    this.addNetwork(name);
                }
            },
            'nnNewNetwork'
        );
    }

    // private
    addNetwork(name) {
        const workspace = this.workspace(),
            unique = workspace.uniqueName(name, workspace.networkNames());

        return this.submit(
            'addNN',
            [[
                'addNetwork',
                workspace.networks.length,
                new NeuralNetwork(unique).snapshot()
            ]],
            [['removeNetwork', unique]]
        ).then(() => workspace.getNetwork(unique));
    }

    renameNetwork() {
        const network = this.currentNetwork(),
            workspace = this.workspace();

        this.ask(
            'Network name',
            network.name,
            name => {
                name = name.trim();
                if (!name) {
                    return this.showError(
                        new Error(localize('A network needs a name'))
                    );
                }
                if (name !== network.name) {
                    name = workspace.uniqueName(name, workspace.networkNames());
                    this.submit(
                        'renameNN',
                        [['renameNetwork', network.name, name]],
                        [['renameNetwork', name, network.name]]
                    );
                }
            },
            'nnRenameNetwork'
        );
    }

    async deleteNetwork() {
        const network = this.currentNetwork(),
            confirmed = network.isEmpty() || await this.ide.confirm(
                localize('Are you sure you want to delete') +
                    ' "' + network.name + '"?',
                'Delete Network'
            );

        if (confirmed) {
            return this.removeNetwork(network);
        }
    }

    // private
    removeNetwork(network) {
        const workspace = this.workspace(),
            ops = [['removeNetwork', network.name]],
            inverse = [[
                'addNetwork',
                workspace.networks.indexOf(network),
                network.snapshot()
            ]];

        if (workspace.networks.length === 1) {
            // a project always keeps at least one network
            const fresh = new NeuralNetwork('Neural Network 1').snapshot();
            ops.push(['addNetwork', 0, fresh]);
            inverse.unshift(['removeNetwork', fresh.name]);
        }
        return this.submit('deleteNN', ops, inverse);
    }

    setNodeIndex(nodeId) {
        const network = this.currentNetwork(),
            node = network.nodes.get(nodeId);

        if (!node) {
            return;
        }
        this.ask(
            localize(node.typeName()) + ' ' + localize('index'),
            node.index,
            index => this.editNetwork('setNNNodeIndex', network, copy =>
                copy.setNodeIndex(nodeId, index)
            ),
            'nnNodeIndex'
        );
    }

    // compiling ////////////////////////////////////////////////////////

    // Make a custom block which does what the network does with the
    // weights it has now, for use without the network (see toBlockXML)
    compileNetwork() {
        const network = this.currentNetwork();

        this.ask(
            'Block name',
            network.name,
            name => {
                name = name.trim();
                if (name) {
                    this.compile(network, name);
                }
            },
            'nnCompile'
        );
    }

    // private - answers a promise of the block's definition (or null)
    compile(network, name) {
        let xml;

        try {
            xml = network.toBlockXML(this.serializer(), name);
        } catch (err) {
            this.showError(err);
            return Promise.resolve(null);
        }
        return SnapActions.importBlocks(xml, name).then(
            blocks => {
                this.ide.showMessage(
                    localize('Made the block') + ' "' + name + '".\n' +
                        localize('It is with the custom blocks.'),
                    3
                );
                return blocks ? blocks[0] : null;
            },
            err => {
                this.showError(err);
                return null;
            }
        );
    }

    // custom node types ////////////////////////////////////////////////

    // private - a serializer for reading node scripts
    serializer() {
        const serializer = SnapActions.serializer;
        serializer.project = this.ide;
        return serializer;
    }

    // asks for a name, creates the definition and opens the editor
    makeNode() {
        this.ask(
            'Enter A Name For The New Node',
            '',
            name => {
                name = name.trim();
                const problem = NNNodeDefinition.invalidName(name);
                if (problem) {
                    return this.showError(new Error(problem));
                }
                this.addDefinition(name);
            },
            'nnMakeNode'
        );
    }

    // private - a new node type from the XML of its definition. The blocks
    // of its script get ids here, which are the same for everyone, so that
    // edits made in its block editor can be shared as well. Answers a
    // promise of the new NNNodeDefinition (or null).
    addDefinitionXML(name, xml) {
        const workspace = this.workspace();

        return this.submit(
            'makeCustomNNNode',
            [[
                'addDefinition',
                workspace.definitions.length,
                SnapActions.assignUniqueIds(xml).toString()
            ]],
            [['removeDefinition', name]]
        ).then(() => workspace.getDefinition(name));
    }

    // private
    uniqueDefinitionName(name) {
        const workspace = this.workspace();
        return workspace.uniqueName(
            name,
            workspace.definitionNames().concat(workspace.builtInNames())
        );
    }

    // private - make a node type and open its editor
    addDefinition(name, script) {
        const unique = this.uniqueDefinitionName(name);

        return this.addDefinitionXML(
            unique,
            this.serializer().nnNodeDefinitionXML(unique, script)
        ).then(definition => {
            if (definition) {
                this.editDefinition(definition);
            }
            return definition;
        });
    }

    // the open block editor for the definition, if any
    editorFor(definition) {
        return this.ide.world().children.find(child =>
            child instanceof BlockEditorMorph &&
                child.definition === definition.definition
        ) || null;
    }

    editDefinition(definition) {
        const editor = this.editorFor(definition);

        if (editor) {
            this.ide.world().add(editor);  // bring to the front
            return editor;
        }
        const newEditor = new BlockEditorMorph(
            definition.definition,
            this.ide.currentSprite
        );
        newEditor.popUp();
        return newEditor;
    }

    renameDefinition(definition) {
        this.ask(
            'Node name',
            definition.name,
            name => {
                name = name.trim();
                const problem = NNNodeDefinition.invalidName(name),
                    isOpen = !!this.editorFor(definition);

                if (problem) {
                    return this.showError(new Error(problem));
                }
                if (name === definition.name) {
                    return;
                }
                name = this.uniqueDefinitionName(name);
                this.submit(
                    'renameCustomNNNode',
                    [['renameDefinition', definition.name, name]],
                    [['renameDefinition', name, definition.name]]
                ).then(made => {
                    const editor = this.editorFor(definition);
                    if (made && isOpen && editor) {
                        // its hat still shows the old name
                        editor.destroy();
                        this.editDefinition(definition);
                    }
                });
            },
            'nnRenameNode'
        );
    }

    duplicateDefinition(definition) {
        const serializer = this.serializer(),
            model = serializer.parse(definition.definition.toXML(serializer)),
            name = this.uniqueDefinitionName(definition.name);

        serializer.flush();
        model.attributes.s = NNNodeDefinition.specFor(name);
        return this.addDefinitionXML(name, model.toString());
    }

    // refused while any node uses the type
    deleteDefinition(definition) {
        const workspace = this.workspace();

        if (workspace.networks.some(
            network => network.usesDefinition(definition)
        )) {
            this.showError(new Error(
                localize('Cannot delete') + ' "' + definition.name + '" ' +
                    localize('while a node is using it')
            ));
            return Promise.resolve(false);
        }
        return this.submit(
            'deleteCustomNNNode',
            [['removeDefinition', definition.name]],
            [[
                'addDefinition',
                workspace.definitions.indexOf(definition),
                // as it is, with the ids of its blocks
                SnapActions.serialize(definition.definition)
            ]]
        );
    }

    // a custom node type whose script does the same as a built-in node,
    // so that students can open one up and see how it works
    editCopyOf(type) {
        return this.addDefinition(
            NNNode.TYPES[type].name,
            NNNodeDefinition.SCRIPTS[type]
        );
    }
}

class NNTabMorph extends Morph {
    constructor(nn) {
        super();

        this.acceptsDrops = false;
        this.nn = nn;
        this.add(nn);
    }

    fixLayout() {
        this.nn.setWidth(this.width());
        this.nn.setHeight(this.height());
        this.nn.setTop(this.top());
        this.nn.setLeft(this.left());
        this.nn.fixLayout();
    }
}

// Editing custom nodes in the block editor ////////////////////////////
//
// A custom node's definition is a CustomBlockDefinition marked "isNNNode".
// It is edited like a custom reporter, except that it always keeps its one
// "inputs" parameter, its name is changed from the node palette, and it is
// never offered as a block.

(function () {
    function isNodePrototype(morph) {
        const block = morph instanceof PrototypeHatBlockMorph ?
            morph : morph.parentThatIsA(PrototypeHatBlockMorph);
        return !!(block && block.definition && block.definition.isNNNode);
    }

    // the prototype hat: no adding, removing or editing of label parts
    // and inputs, no changing the block type or category
    function freeze(proto, selector, result) {
        const original = proto[selector];
        proto[selector] = function () {
            if (isNodePrototype(this)) {
                return result;
            }
            return original.apply(this, arguments);
        };
    }

    freeze(PrototypeHatBlockMorph.prototype, 'mouseClickLeft');
    freeze(PrototypeHatBlockMorph.prototype, 'userMenu', null);
    freeze(BlockLabelFragmentMorph.prototype, 'mouseClickLeft');
    freeze(BlockLabelFragmentMorph.prototype, 'userMenu', null);
    freeze(BlockLabelFragmentMorph.prototype, 'mouseEnter');
    // the (+) for adding label parts or inputs: still there, so that the
    // block keeps its size, but invisible and without effect
    freeze(BlockLabelPlaceHolderMorph.prototype, 'mouseClickLeft');
    freeze(BlockLabelPlaceHolderMorph.prototype, 'mouseEnter');
    freeze(BlockLabelPlaceHolderMorph.prototype, 'render');
    freeze(BlockInputFragmentMorph.prototype, 'mouseClickLeft');

    const clickBlock = CustomReporterBlockMorph.prototype.mouseClickLeft,
        blockMenu = CustomReporterBlockMorph.prototype.userMenu;
    CustomReporterBlockMorph.prototype.mouseClickLeft = function () {
        if (this.isPrototype && isNodePrototype(this)) {
            return;
        }
        return clickBlock.apply(this, arguments);
    };
    CustomReporterBlockMorph.prototype.userMenu = function () {
        if (this.isPrototype && isNodePrototype(this)) {
            return null;
        }
        return blockMenu.apply(this, arguments);
    };

    const init = BlockEditorMorph.prototype.init;
    BlockEditorMorph.prototype.init = function (definition, target) {
        init.call(this, definition, target);
        if (definition.isNNNode) {
            this.labelString = 'Node Editor';
            this.createLabel();
            this.fixLayout();
        }
    };

    // node definitions live apart from the custom blocks, so they never
    // clash with a block of the same name
    const doubles = SpriteMorph.prototype.doubleDefinitionsFor;
    SpriteMorph.prototype.doubleDefinitionsFor =
    StageMorph.prototype.doubleDefinitionsFor = function (definition) {
        if (definition.isNNNode) {
            return [];
        }
        return doubles.call(this, definition);
    };
})();
