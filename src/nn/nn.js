/** @import { Morph, BoxMorph } from "../morphic.js" */
/** @import { IDE_Morph } from "../gui.js" */
/** @import { SpriteMorph } from "../objects.js" */
/** @import { PushButtonMorph } from "../widgets.js" */
/** @typedef {"input" | "output" | "custom"} NodeType */

// TODO: Colors should be moved to a IDE_Morph Prototype property
const NN_HIGHLIGHT_COLOR = new Color(153, 255, 213);
class NNEdge {
    constructor(input, output) {
        this.color = new Color(200, 0, 0, 1);
        this.input = input;
        this.output = output;
        this.isDraggable = true;
    }
}

class NNInputMorph extends Morph {
    constructor() {
        super();
        this.setExtent(new Point(10, 10));
        this.connections = [];
        this.highlighted = false;
        this.color = IDE_Morph.prototype.buttonLabelColor;
    }

    mouseClickLeft() {
        /** @type {NNFrameMorph?} */
        const graph = this.parentThatIsA(NNFrameMorph);
        if (graph.hangingEdge && graph.hangingEdge.output == null) {
            graph?.connectHangingEdge(this);
        } else {
            const newEdge = new NNEdge(null, this);
            graph?.prepareHangingEdge(newEdge);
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
        this.connections = [];
        this.mouseMove = nop;
        this.color = IDE_Morph.prototype.buttonLabelColor;
        this.highlighted = false;
    }

    mouseClickLeft() {
        /** @type {NNFrameMorph?} */
        const graph = this.parentThatIsA(NNFrameMorph);
        if (graph.hangingEdge && graph.hangingEdge.input == null) {
            graph?.connectHangingEdge(this);
        } else {
            const newEdge = new NNEdge(this, null);
            graph?.prepareHangingEdge(newEdge);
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
    /** @param {NodeType} type */
    constructor(type, name, input = true, output = true) {
        super();
        this.setColor(SpriteMorph.prototype.blockColor.operators);

        this.name = new StringMorph(name);
        this.name.isBold = true;
        this.name.fontSize = 18;
        this.name.setColor(WHITE);
        this.name.fixLayout();

        this.add(this.name);

        this.id = null;
        this.isTemplate = true;
        this.nodeType = type;

        if (input) {
            this.input = new NNInputMorph();
            this.add(this.input);
        }

        if (output) {
            this.output = new NNOutputMorph();
            this.add(this.output);
        }

        this.fixLayout();
    }

    fixLayout() {
        this.bounds.setExtent(new Point(100, 100));
        this.name.setCenter(this.center());

        if (this.input) {
            this.input.setCenter(new Point(this.left(), this.center().y));
        }
        if (this.output) {
            this.output.setCenter(new Point(this.right(), this.center().y));
        }
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const halfWidth = this.width() / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(0), radians(360));
        ctx.fillStyle = this.color.toString();
        ctx.fill();
    }

    userMenu() {
        const menu = new MenuMorph(this);
        menu.addItem("Test", () => console.log(this));
        return menu;
    }
}

class NNInputNodeMorph extends NNNodeMorph {
    constructor() {
        super("input", "Input", false, true);
        this.setColor(SpriteMorph.prototype.blockColor.control);
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const rounding = 10;
        const width = this.width();
        const height = this.height();
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(-90), radians(90));
        ctx.arcTo(0, height, 0, halfHeight, rounding);
        ctx.arcTo(0, 0, halfWidth, 0, rounding);
        ctx.fillStyle = this.color.toString();
        ctx.fill();
    }
}

class NNOutputNodeMorph extends NNNodeMorph {
    constructor() {
        super("output", "Output", true, false);
        this.setColor(SpriteMorph.prototype.blockColor.variables);
    }

    /** @param {CanvasRenderingContext2D} ctx */
    render(ctx) {
        const rounding = 10;
        const width = this.width();
        const height = this.height();
        const halfWidth = width / 2;
        const halfHeight = height / 2;
        ctx.beginPath();
        ctx.arc(halfWidth, halfWidth, halfWidth, radians(90), radians(270));
        ctx.arcTo(width, 0, width, halfHeight, rounding);
        ctx.arcTo(width, height, halfWidth, height, rounding);
        ctx.fillStyle = this.color.toString();
        ctx.fill();
    }
}

class NNNameMorph extends PushButtonMorph {
    constructor(callback) {
        super(null, callback, "Neural Network 1 ▼");
        this.labelShadowColor = CLEAR;
        this.labelColor = IDE_Morph.prototype.buttonLabelColor;
        this.contrast = 20;
        this.color = IDE_Morph.prototype.tabColors[0];
        this.fixLayout();
        this.rerender();
    }

    render(ctx) {
        this.drawOutline(ctx);
        this.drawBackground(ctx, this.color);
        this.drawEdges(
            ctx,
            this.color,
            this.color.darker(this.contrast),
            this.color.lighter(this.contrast),
        );
    }
}

class NNSelectBox {
    constructor(anchor) {
        this.anchor = anchor;
    }

    /** @param {NNNodeMorph[]} nodes  */
    select(nodes) {
        nodes.forEach((node) => {
            if (node.input) node.input.highlighted = true;
        });
    }
}

class NNFrameMorph extends FrameMorph {
    constructor() {
        super(null);
        this.color = IDE_Morph.prototype.groupColor;
        this.isDraggable = false;

        this.edges = [];
        this.hangingEdge = null;

        this.selections = [];
        this.selectBox = null;
    }

    render(ctx) {
        FrameMorph.prototype.render.call(this, ctx);
        for (const edge of this.edges) {
            this.renderEdge(ctx, edge);
        }
        if (this.hangingEdge) {
            this.renderEdge(ctx, this.hangingEdge);
        }

        if (this.selectBox) {
            this.renderSelector(ctx, this.selectBox);
        }
    }

    renderEdge(ctx, edge) {
        ctx.beginPath();
        ctx.strokeStyle = IDE_Morph.prototype.buttonLabelColor.toString();
        ctx.lineWidth = 4;
        ctx.lineJoin = "round";
        if (edge.input) {
            const start = edge.input.center();
            ctx.moveTo(start.x - this.left(), start.y - this.top());
        } else {
            const start = this.world().hand.center();
            ctx.moveTo(start.x - this.left(), start.y - this.top());
        }
        if (edge.output) {
            const end = edge.output.center();
            ctx.lineTo(end.x - this.left(), end.y - this.top());
        } else {
            const end = this.world().hand.center();
            ctx.lineTo(end.x - this.left(), end.y - this.top());
        }
        ctx.stroke();
    }

    /** @param {CanvasRenderingContext2D} ctx */
    renderSelector(ctx, selector) {
        const anchor = selector.anchor.subtract(this.topLeft());
        const corner = this.world().hand.center().subtract(this.topLeft());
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

    wantsDropOf(aMorph) {
        return aMorph instanceof NNNodeMorph;
    }

    reactToDropOf(aMorph) {
        aMorph.id = 1;
    }

    /** @param {NNEdge} anEdge */
    prepareHangingEdge(anEdge) {
        this.hangingEdge = anEdge;
        if (anEdge.input) anEdge.input.highlighted = true;
        if (anEdge.output) anEdge.output.highlighted = true;
        this.rerender();
    }

    connectHangingEdge(aMorph) {
        const edge = this.hangingEdge;
        this.hangingEdge = null;
        if (edge.input == null) {
            edge.input = aMorph;
        } else if (edge.output == null) {
            edge.output = aMorph;
        }

        this.edges.push(edge);
        edge.input.highlighted = false;
        edge.output.highlighted = false;
        this.rerender();
    }

    step() {
        if (this.hangingEdge || this.edges.length || this.selectBox) {
            this.rerender();
        }
    }

    mouseClickLeft() {
        if (this.hangingEdge) {
            if (this.hangingEdge.input)
                this.hangingEdge.input.highlighted = false;
            if (this.hangingEdge.output)
                this.hangingEdge.output.highlighted = false;
            this.hangingEdge = null;
            this.changed();
        }
        if (this.selectBox) {
            this.selectBox.select(this.children);
            this.selectBox = null;
            this.changed();
        }
    }

    prepareSelectionMorph(pos) {
        this.selectBox = new NNSelectBox(pos);
        console.log("Selecting");
    }
}

class NNGraphMorph extends ScrollFrameMorph {
    constructor() {
        const contents = new NNFrameMorph();
        super(contents);
        contents.scrollFrame = this;
        this.acceptsDrops = false;

        const callback = () => {
            console.log(this);
        };

        this.title = new NNNameMorph(callback);
        this.add(this.title);
    }

    fixLayout() {
        this.title.setCenter(this.center());
        this.title.setTop(this.top() + 40);
    }

    mouseDownLeft(pos) {
        if (world.currentKey === 16) {
            this.contents.prepareSelectionMorph(pos);
        } else {
            super.mouseDownLeft(pos);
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
    constructor() {
        super();
        this.inputNode = new NNInputNodeMorph();
        this.outputNode = new NNOutputNodeMorph();
        this.addContents(this.inputNode);
        this.addContents(this.outputNode);
        this.createButton = new NNCreateNodeButton(this, this.openNodeCreator);
        this.addContents(this.createButton);
        this.nodes = [];
        for (const node of this.nodes) {
            this.addContents(node);
        }

        this.acceptsDrops = false;

        this.contents.wantsDropOf = (aMorph) => aMorph instanceof NNNodeMorph;

        this.contents.reactToDropOf = (droppedMorph, hand) => {
            if (!(droppedMorph instanceof NNNodeMorph)) {
                throw new Error("nnpalette only accepts NNNodeMorph drops");
            }
            if (droppedMorph.id) {
                SnapActions.removeNNNode(droppedMorph);
            } else {
                droppedMorph.perish();
            }
        };
    }

    fixLayout() {
        const gap = 37;
        let offset = this.left() + gap;
        this.inputNode.setCenter(this.center());
        this.inputNode.setLeft(offset);
        offset += this.inputNode.width() + gap;
        this.outputNode.setCenter(this.center());
        this.outputNode.setLeft(offset);
        offset += this.outputNode.width() + gap;

        for (const node of this.nodes) {
            node.setCenter(this.center());
            node.setLeft(offset);
            offset += node.width() + gap;
        }
        this.createButton.setCenter(this.center());
        this.createButton.setLeft(offset);
    }

    openNodeCreator() {
        const dialog = new DialogBoxMorph(this, this.createNode);
        dialog.prompt("Enter A Name For The New Node", null, window.world);
    }

    createNode(name) {
        const newNode = new NNNodeMorph("custom", name);
        this.nodes.push(newNode);
        this.fixLayout(); // fix position before adding to render tree
        this.addContents(newNode);
    }
}

class NNManagerMorph extends Morph {
    constructor() {
        super();
        this.graph = new NNGraphMorph();
        this.palette = new NNPaletteMorph();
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

        this.graph.setWidth(width);
        this.graph.setHeight(height * (5 / 6) - 0.5);
        this.graph.setTop(top);
        this.graph.setColor(IDE_Morph.prototype.groupColor);

        this.palette.setWidth(width);
        this.palette.setHeight(height * (1 / 6));
        this.palette.setBottom(bottom);
        this.palette.setColor(SpriteMorph.prototype.paletteColor);
    }
}

class NNTabMorph extends Morph {
    /** @param {NNManagerMorph} nn  */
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
